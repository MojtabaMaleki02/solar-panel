'''Prices and assumptions from the JSON files in data/, reloaded automatically when a file changes.

data/
  defaults.json        prices used where a country sets none
  countries/XX.json    one file per country (ISO 3166 code); any price left out comes from defaults.json
  system.json          panel and system assumptions
  verdict.json         limits for "Good place for solar" / "Worth considering"
  schema/*.schema.json the rules for each file: types, ranges, required fields, descriptions

The schema files are the only place the rules live: editors use them for checking and hover help
(each data file names its schema in "$schema"), and this module checks every file against them.
A broken file never takes the app down: the last good settings stay in use and the problem is
reported by error() and at /healthz.
'''
import copy
import difflib
import json
import os
import pathlib
import re
import threading

from . import config

DATA_DIR = config.ROOT / 'data'

# File (pattern) -> schema in data/schema/. Add a line here to add a new kind of data file.
FILES = {
    'defaults.json': 'defaults',
    'system.json': 'system',
    'verdict.json': 'verdict',
    'countries/*.json': 'country',
    'ai.json': 'ai',
}
META = {'$schema', 'source', 'updated'}   # documentation only, not passed to the app
COUNTRY_RE = re.compile(r'^[A-Z]{2}$')


class SettingsError(Exception):
    pass


_lock = threading.Lock()
_state = {'signature': None, 'settings': None, 'error': None}


def _dir():
    d = os.environ.get('SOLAR_DATA_DIR')
    return config.ROOT / d if d else DATA_DIR


def _read_json(path, root):
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except json.JSONDecodeError as e:
        raise SettingsError('{} is not valid JSON: {} (line {}, column {}).'.format(
            path.relative_to(root), e.msg, e.lineno, e.colno))


def _load_schema(path, root):
    '''A schema with its "$ref" (a sibling file) merged in: properties, required, and whether extra keys are refused.'''
    raw = _read_json(path, root)
    out = {'properties': {}, 'required': [], 'closed': False, 'description': raw.get('description', ''), 'root': raw}
    if '$ref' in raw:
        base = _load_schema(path.parent / raw['$ref'], root)
        out['properties'].update(base['properties'])
        out['required'] += base['required']
    out['properties'].update(raw.get('properties', {}))
    out['required'] += raw.get('required', [])
    out['closed'] = raw.get('additionalProperties') is False or raw.get('unevaluatedProperties') is False
    return out


def _resolve(rule, root):
    '''Follow a local "$ref": "#/$defs/name" inside the same schema file.'''
    ref = rule.get('$ref', '')
    if ref.startswith('#/$defs/'):
        rule = dict(root.get('$defs', {})[ref[len('#/$defs/'):]], **{k: v for k, v in rule.items() if k != '$ref'})
    return rule


def _check(where, values, schema):
    '''Check one file's content against its schema, with messages a non-programmer can act on.'''
    if not isinstance(values, dict):
        raise SettingsError('{} must be a JSON object: {{ ... }}.'.format(where))
    props = schema['properties']
    out = {}
    for key, value in values.items():
        rule = props.get(key)
        if rule is not None:
            rule = _resolve(rule, schema['root'])
        if rule is None:
            if not schema['closed']:
                continue
            close = difflib.get_close_matches(key, [p for p in props if p not in META], n=1)
            raise SettingsError('Unknown setting "{}" in {}.{}'.format(
                key, where, ' Did you mean "{}"?'.format(close[0]) if close else ''))
        kind = rule.get('type')
        if kind == 'object':
            value = _check('{} > {}'.format(where, key), value, {
                'properties': rule.get('properties', {}), 'required': rule.get('required', []), 'root': schema['root'],
                'closed': rule.get('additionalProperties') is False})
        elif kind == 'boolean':
            if not isinstance(value, bool):
                raise SettingsError('{} in {} must be true or false (without quotes).'.format(key, where))
        elif kind == 'string':
            if not isinstance(value, str):
                raise SettingsError('{} in {} must be text in double quotes.'.format(key, where))
            if 'pattern' in rule and not re.search(rule['pattern'], value):
                raise SettingsError('{} in {} is not in the right form. Expected: {}'.format(
                    key, where, rule.get('description', rule['pattern'])))
        elif kind in ('number', 'integer'):
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise SettingsError('{} in {} must be a number (without quotes).'.format(key, where))
            if kind == 'integer':
                if value != int(value):
                    raise SettingsError('{} in {} must be a whole number.'.format(key, where))
                value = int(value)
            lo, hi = rule.get('minimum'), rule.get('maximum')
            if (lo is not None and value < lo) or (hi is not None and value > hi):
                raise SettingsError('{} in {} must be between {} and {}.'.format(key, where, lo, hi))
        if key not in META:
            out[key] = value
    missing = [k for k in schema['required'] if k not in values]
    if missing:
        raise SettingsError('{} is missing: {}.'.format(where, ', '.join(missing)))
    return out


def _files(root):
    '''Every data file with the schema it must follow; unexpected files are an error, not silently ignored.'''
    found = {}
    for pattern, kind in FILES.items():
        for path in sorted(root.glob(pattern)):
            found[path] = kind
    for path in sorted(root.rglob('*.json')):
        if path not in found and path.parent != root / 'schema':
            raise SettingsError('Unknown file {}. Data files go in: {}.'.format(
                path.relative_to(root), ', '.join(FILES)))
    return found


def parse(root):
    '''Read and check every file in a data directory.'''
    root = pathlib.Path(root)
    if not root.is_dir():
        raise SettingsError('Data folder not found: {}'.format(root))
    schemas = {}
    out = {'countries': {}}
    for path, kind in _files(root).items():
        where = str(path.relative_to(root))
        schema_path = root / 'schema' / (kind + '.schema.json')
        if kind not in schemas:
            schemas[kind] = _load_schema(schema_path, root)
        values = _read_json(path, root)
        expected = os.path.relpath(schema_path, path.parent).replace(os.sep, '/')
        if isinstance(values, dict) and values.get('$schema', expected) != expected:
            raise SettingsError('"$schema" in {} must be "{}".'.format(where, expected))
        checked = _check(where, values, schemas[kind])
        if kind == 'country':
            code = path.stem
            if not COUNTRY_RE.match(code):
                raise SettingsError('Country file {} must be named with a 2-letter code in capitals, such as DE.json.'.format(where))
            out['countries'][code] = checked
        else:
            out[kind] = checked
    out.setdefault('ai', None)   # optional: AI features run in demo mode without it
    for kind in ('defaults', 'system', 'verdict'):
        if kind not in out:
            raise SettingsError('{}.json is missing from the data folder.'.format(kind))
    v = out['verdict']
    if v['ok_min_yield'] > v['good_min_yield'] or v['ok_max_payback_years'] < v['good_max_payback_years']:
        raise SettingsError('verdict.json: "ok" limits must be looser than "good" limits.')
    return out


def _signature(root):
    '''Changes when any file in the data folder is added, removed or edited.'''
    try:
        return tuple((str(p), p.stat().st_mtime_ns, p.stat().st_size) for p in sorted(root.rglob('*.json')))
    except OSError:
        return None


def current():
    '''The settings in use, reloading the data folder if anything in it changed.'''
    root = _dir()
    sig = (root, _signature(root))
    with _lock:
        if _state['settings'] is not None and sig == _state['signature']:
            return _state['settings']
        try:
            _state['settings'] = parse(root)
            _state['error'] = None
        except SettingsError as e:
            _state['error'] = str(e)
            if _state['settings'] is None:
                raise
        _state['signature'] = sig
        return _state['settings']


def error():
    '''The problem with the data files, if any (the last good settings stay in use).'''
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
