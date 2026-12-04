'''Fetching external data (PVGIS, geocoder) with a disk cache, retries and limits.'''
import hashlib
import json
import threading
import time

import requests

from . import config


class SourceError(Exception):
    '''A data service failed. user_error=True means the request itself was invalid (e.g. a point at sea).'''

    def __init__(self, message, user_error=False):
        super().__init__(message)
        self.user_error = user_error


_session = requests.Session()
_session.headers['User-Agent'] = config.USER_AGENT
_pvgis_slots = threading.BoundedSemaphore(config.PVGIS_MAX_PARALLEL)
_geocoder_lock = threading.Lock()
_geocoder_last = [0.0]


# ------------------------------------------------------------------ disk cache

def _cache_path(kind, key):
    digest = hashlib.sha1(json.dumps(key, sort_keys=True).encode()).hexdigest()[:20]
    return config.CACHE_DIR / kind / (digest + '.json')


def cached(kind, key, fetch, days=None):
    path = _cache_path(kind, key)
    max_age = (days if days is not None else config.CACHE_DAYS) * 86400
    try:
        if time.time() - path.stat().st_mtime < max_age:
            return json.loads(path.read_text())
    except (OSError, ValueError):
        pass
    data = fetch()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix('.tmp{}'.format(threading.get_ident()))
        tmp.write_text(json.dumps(data))
        tmp.replace(path)
    except OSError:
        pass  # caching is best-effort
    return data


# ------------------------------------------------------------------ PVGIS

def _pvgis(endpoint, params):
    params = dict(params, outputformat='json')
    last = None
    for attempt in range(3):
        with _pvgis_slots:
            try:
                r = _session.get(config.PVGIS_URL + endpoint, params=params, timeout=45)
            except requests.RequestException as e:
                last = SourceError('Could not reach the solar data service (PVGIS). Please try again.')
                time.sleep(1.5 * (attempt + 1))
                continue
        if r.status_code == 200:
            return r.json()
        if r.status_code in (429, 500, 502, 503, 504):
            last = SourceError('The solar data service (PVGIS) is busy. Please try again in a moment.')
            time.sleep(1.5 * (attempt + 1))
            continue
        try:
            msg = r.json().get('message')
        except ValueError:
            msg = None
        raise SourceError(msg or 'The solar data service rejected this location.', user_error=True)
    raise last


def tmy(lat, lon):
    '''Typical meteorological year, hourly, with terrain shading of direct sun.'''
    key = {'lat': round(lat, 2), 'lon': round(lon, 2)}
    return cached('tmy', key, lambda: _pvgis('tmy', dict(key, usehorizon=1)))


def monthly_history(lat, lon):
    '''Monthly horizontal sunshine and temperature for every year of the database.'''
    key = {'lat': round(lat, 2), 'lon': round(lon, 2)}
    return cached('mrcalc', key, lambda: _pvgis('MRcalc', dict(key, horirrad=1, avtemp=1)))


def horizon(lat, lon):
    key = {'lat': round(lat, 3), 'lon': round(lon, 3)}
    return cached('horizon', key, lambda: _pvgis('printhorizon', key))


# ------------------------------------------------------------------ geocoder

def _geocoder(endpoint, params):
    with _geocoder_lock:  # usage policy of public Nominatim: max 1 request per second
        wait = config.GEOCODER_MIN_INTERVAL_S - (time.time() - _geocoder_last[0])
        if wait > 0:
            time.sleep(wait)
        _geocoder_last[0] = time.time()
    try:
        r = _session.get(config.GEOCODER_URL + endpoint, params=dict(params, format='json'), timeout=15)
        r.raise_for_status()
        return r.json()
    except (requests.RequestException, ValueError):
        raise SourceError('Address search is not available right now.')


def search(text):
    key = {'q': text.strip().lower()}
    rows = cached('search', key, lambda: _geocoder('search', {'q': text, 'limit': 5}), days=30)
    return [{'name': r['display_name'], 'lat': float(r['lat']), 'lon': float(r['lon'])} for r in rows]


def address(lat, lon):
    '''{'name': full address, 'country_code': 'DE'}, or None if the geocoder is unavailable.'''
    key = {'lat': round(lat, 4), 'lon': round(lon, 4)}
    try:
        d = cached('reverse-v2', key, lambda: _geocoder('reverse', dict(key, zoom=18, addressdetails=1)), days=90)
    except SourceError:
        return None
    if not isinstance(d, dict) or 'display_name' not in d:
        return None
    return {'name': d['display_name'], 'country_code': (d.get('address') or {}).get('country_code', '').upper() or None}
