'''Builds the full analysis of one spot from cached data and the yield model.'''
import statistics
import threading
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor

from . import settings, sources
from .model import ASPECT, DIRECTIONS, Site, weather_from_tmy

_pool = ThreadPoolExecutor(max_workers=16)
_sites = OrderedDict()          # (lat, lon) rounded -> Site, most recently used last
_sites_lock = threading.Lock()
MAX_SITES = 64                  # each Site holds one year of hourly weather (~1 MB)


def _yearly_sunshine(history):
    years = {}
    for r in history['outputs']['monthly']:
        years.setdefault(r['year'], []).append(r['H(h)_m'])
    return [sum(v) for v in years.values() if len(v) == 12]


def _monthly_sunshine(history):
    '''Long-term average horizontal sunshine per calendar month, kWh/m2.'''
    months = [[] for _ in range(12)]
    for r in history['outputs']['monthly']:
        months[r['month'] - 1].append(r['H(h)_m'])
    return [statistics.mean(m) for m in months] if all(months) else None


def get_site(lat, lon, history):
    key = (round(lat, 2), round(lon, 2))
    with _sites_lock:
        if key in _sites:
            _sites.move_to_end(key)
            return _sites[key]
    data = sources.tmy(lat, lon)
    loc = data['inputs']['location']
    yearly = _yearly_sunshine(history) if history else []
    site = Site(loc['latitude'], loc['longitude'], loc['elevation'], weather_from_tmy(data),
                loc.get('irradiance_time_offset', 0.0), _monthly_sunshine(history) if history else None)
    site.source = data['inputs'].get('meteo_data', {})
    site.yearly_sunshine = yearly
    with _sites_lock:
        _sites[key] = site
        while len(_sites) > MAX_SITES:
            _sites.popitem(last=False)
    return site


def analyse(lat, lon, facing='best', tilt=35):
    history_job = _pool.submit(sources.monthly_history, lat, lon)
    horizon_job = _pool.submit(sources.horizon, lat, lon)
    address_job = _pool.submit(sources.address, lat, lon)

    try:
        history = history_job.result()
    except sources.SourceError as e:
        if e.user_error:
            raise
        history = None  # only refines the result; carry on without it
    site = get_site(lat, lon, history)
    addr = address_job.result()
    cfg = settings.for_country(addr['country_code'] if addr else None)
    loss = cfg['system']['system_losses_pct'] / 100

    best_tilt, best_az = site.best_orientation()
    if facing == 'best':
        plane = (best_tilt, best_az)
    elif facing == 'flat':
        plane = (0, 0)
    else:
        plane = (tilt, ASPECT[facing])
    main = site.analyse(*plane, loss=loss)

    directions = [{'key': k, 'label': label, 'kwh': site.yearly_kwh(tilt, a, loss)} for k, label, a in DIRECTIONS]
    directions.append({'key': 'flat', 'label': 'Flat', 'kwh': site.yearly_kwh(0, 0, loss)})

    yearly = site.yearly_sunshine
    variation = (statistics.pstdev(yearly) / statistics.mean(yearly) * 100) if len(yearly) > 2 else None

    try:
        hz = horizon_job.result()['outputs']
        horizon = {
            'terrain': [[h['A'], h['H_hor']] for h in hz['horizon_profile']],
            'summer': [[h['A_sun(s)'], h['H_sun(s)']] for h in hz['summer_solstice']],
            'winter': [[h['A_sun(w)'], h['H_sun(w)']] for h in hz['winter_solstice']],
        }
    except (sources.SourceError, KeyError):
        horizon = None

    src = site.source
    return {
        'place': {'lat': lat, 'lon': lon, 'elevation': site.elevation, 'address': addr['name'] if addr else None,
                  'country': addr['country_code'] if addr else None},
        'settings': cfg,
        'main': main,
        'best': {'kwh': site.yearly_kwh(best_tilt, best_az, loss), 'tilt': best_tilt, 'azimuth': best_az},
        'directions': directions,
        'direction_tilt': tilt,
        'horizon': horizon,
        'climate': {
            'monthly_temp': site.monthly_temperature(),
            'sunshine_variation_pct': variation,
        },
        'source': '{} sunshine and {} weather data, {}–{}'.format(
            src.get('radiation_db', 'PVGIS'), src.get('meteo_db', ''), src.get('year_min', ''), src.get('year_max', '')),
    }
