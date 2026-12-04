'''Prices and assumptions from settings.toml, reloaded automatically when the file changes.

A broken file never takes the app down: the last good settings stay in use and
the problem is reported by error() and at /healthz.
'''
import copy
import os
import re
import threading
import tomllib

from . import config

PATH = config.ROOT / 'settings.toml'

# name: (type, minimum, maximum). Every key must be listed, so typos are caught.
PRICES = {
    'currency': (str, None, None),
    'electricity_price': (float, 0, 100),
    'electricity_price_rise_pct': (float, -20, 50),
    'feed_in_tariff': (float, 0, 100),
    'self_use_pct': (float, 0, 100),
    'installation_cost_per_kwp': (float, 0, 1_000_000),
    'maintenance_pct': (float, 0, 20),
    'grid_co2_kg_per_kwh': (float, 0, 2),
}
SYSTEM = {
    'panel_watt': (float, 50, 2000),
    'panel_area_m2': (float, 0.2, 10),
    'usable_share_pct': (float, 5, 100),
    'lifetime_years': (int, 1, 60),
    'degradation_pct': (float, 0, 5),
    'system_losses_pct': (float, 0, 60),
}
VERDICT = {
    'good_min_yield': (float, 0, 5000),
    'good_max_payback_years': (float, 0, 100),
    'ok_min_yield': (float, 0, 5000),
    'ok_max_payback_years': (float, 0, 100),
}
CURRENCY_RE = re.compile(r'^[A-Z]{3}$')
COUNTRY_RE = re.compile(r'^[A-Z]{2}$')


class SettingsError(Exception):
    pass


_lock = threading.Lock()
_state = {'mtime': None, 'path': None, 'settings': None, 'error': None}


def _path():
    return config.ROOT / os.environ['SOLAR_SETTINGS_FILE'] if os.environ.get('SOLAR_SETTINGS_FILE') else PATH


def _check_section(where, values, schema, required=True):
    if not isinstance(values, dict):
        raise SettingsError('[{}] must be a section.'.format(where))
    out = {}
    for key, value in values.items():
        if key not in schema:
            close = [k for k in schema if k.split('_')[0] == key.split('_')[0]]
            raise SettingsError('Unknown setting "{}" in [{}].{}'.format(
                key, where, ' Did you mean "{}"?'.format(close[0]) if close else ''))
        kind, lo, hi = schema[key]
        if kind is str:
            if not isinstance(value, str):
                raise SettingsError('{} in [{}] must be text in quotes.'.format(key, where))
            if key == 'currency' and not CURRENCY_RE.match(value):
                raise SettingsError('currency in [{}] must be a 3-letter code such as EUR or GBP.'.format(where))
        else:
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise SettingsError('{} in [{}] must be a number.'.format(key, where))
            if kind is int and value != int(value):
                raise SettingsError('{} in [{}] must be a whole number.'.format(key, where))
            if not lo <= value <= hi:
                raise SettingsError('{} in [{}] must be between {} and {}.'.format(key, where, lo, hi))
            value = kind(value)
        out[key] = value
    if required:
        missing = [k for k in schema if k not in out]
        if missing:
            raise SettingsError('[{}] is missing: {}.'.format(where, ', '.join(missing)))
    return out


def parse(text):
    try:
        raw = tomllib.loads(text)
    except tomllib.TOMLDecodeError as e:
        raise SettingsError('settings.toml is not valid: {}'.format(e))
    unknown = set(raw) - {'defaults', 'countries', 'system', 'verdict'}
    if unknown:
        raise SettingsError('Unknown section(s): {}.'.format(', '.join('[{}]'.format(u) for u in sorted(unknown))))
    out = {
        'defaults': _check_section('defaults', raw.get('defaults'), PRICES),
        'system': _check_section('system', raw.get('system'), SYSTEM),
        'verdict': _check_section('verdict', raw.get('verdict'), VERDICT),
        'countries': {},
    }
    for code, values in (raw.get('countries') or {}).items():
        if not COUNTRY_RE.match(code):
            raise SettingsError('Country "{}" must be a 2-letter code in capitals, such as DE or NL.'.format(code))
        if not isinstance(values, dict):
            raise SettingsError('[countries.{}] must be a section.'.format(code))
        values = dict(values)
        name = values.pop('name', code)
        if not isinstance(name, str):
            raise SettingsError('name in [countries.{}] must be text in quotes.'.format(code))
        out['countries'][code] = dict(_check_section('countries.' + code, values, PRICES, required=False), name=name)
    v = out['verdict']
    if v['ok_min_yield'] > v['good_min_yield'] or v['ok_max_payback_years'] < v['good_max_payback_years']:
        raise SettingsError('[verdict]: "ok" limits must be looser than "good" limits.')
    return out


def current():
    '''The settings in use, reloading the file if it changed.'''
    path = _path()
    try:
        mtime = path.stat().st_mtime
    except OSError:
        mtime = None
    with _lock:
        if _state['settings'] is not None and mtime == _state['mtime'] and path == _state['path']:
            return _state['settings']
        try:
            if mtime is None:
                raise SettingsError('Settings file not found: {}'.format(path))
            _state['settings'] = parse(path.read_text(encoding='utf-8'))
            _state['error'] = None
        except SettingsError as e:
            _state['error'] = str(e)
            if _state['settings'] is None:
                raise
        _state['mtime'], _state['path'] = mtime, path
        return _state['settings']


def error():
    '''The problem with the settings file, if any (the last good settings stay in use).'''
    try:
        current()
    except SettingsError as e:
        return str(e)
    return _state['error']


def for_country(code):
    '''Everything the page needs: prices for this country, plus system and verdict settings.'''
    s = current()
    code = (code or '').upper()
    country = s['countries'].get(code)
    prices = dict(s['defaults'])
    if country:
        prices.update({k: v for k, v in country.items() if k != 'name'})
    return {
        'country': code or None,
        'country_name': country['name'] if country else None,
        'has_profile': bool(country),
        'prices': prices,
        'system': copy.deepcopy(s['system']),
        'verdict': copy.deepcopy(s['verdict']),
    }
