import json
import os
import shutil
import time

import pytest

from app import settings
from app.settings import SettingsError, parse


@pytest.fixture
def data(tmp_path):
    '''A copy of the shipped data folder to break in different ways.'''
    root = tmp_path / 'data'
    shutil.copytree(settings.DATA_DIR, root)
    return root


def edit(root, file, **changes):
    path = root / file
    values = json.loads(path.read_text())
    for key, value in changes.items():
        if value is None:
            values.pop(key, None)
        else:
            values[key] = value
    path.write_text(json.dumps(values))


def test_shipped_data_is_valid():
    s = parse(settings.DATA_DIR)
    assert s['defaults']['currency'] == 'EUR'
    assert 'source' not in s['defaults'] and '$schema' not in s['defaults']
    assert s['countries']['DE'] == {'name': 'Germany'}
    assert isinstance(s['system']['lifetime_years'], int)


def test_every_data_file_names_its_schema():
    '''So editors check the same rules as the app.'''
    for path, kind in settings._files(settings.DATA_DIR).items():
        target = (path.parent / json.loads(path.read_text())['$schema']).resolve()
        assert target == (settings.DATA_DIR / 'schema' / (kind + '.schema.json')).resolve(), path


def test_country_overrides_defaults(data):
    (data / 'countries' / 'CH.json').write_text(json.dumps(
        {'$schema': '../schema/country.schema.json', 'name': 'Switzerland', 'currency': 'CHF',
         'electricity_price': 0.27, 'updated': '2026-12-01'}))
    assert parse(data)['countries']['CH'] == {'name': 'Switzerland', 'currency': 'CHF', 'electricity_price': 0.27}


@pytest.mark.parametrize("file, changes, message", [
    ('defaults.json', {'feedin_tariff': 0.1}, 'Unknown setting "feedin_tariff" in defaults.json. Did you mean "feed_in_tariff"'),
    ('countries/DE.json', {'electricity_price': -1}, 'electricity_price in countries/DE.json must be between'),
    ('defaults.json', {'currency': 'euro'}, 'currency in defaults.json is not in the right form'),
    ('defaults.json', {'updated': 'last week'}, 'updated in defaults.json is not in the right form'),
    ('system.json', {'lifetime_years': 25.5}, 'whole number'),
    ('defaults.json', {'maintenance_pct': '1'}, 'must be a number'),
    ('defaults.json', {'maintenance_pct': True}, 'must be a number'),
    ('system.json', {'panel_watt': None}, 'system.json is missing: panel_watt'),
    ('countries/DE.json', {'name': None}, 'missing: name'),
    ('verdict.json', {'good_min_yield': 500}, 'looser'),
    ('system.json', {'$schema': 'schema/verdict.schema.json'}, r'"\$schema" in system.json must be'),
])
def test_mistakes_are_explained(data, file, changes, message):
    edit(data, file, **changes)
    with pytest.raises(SettingsError, match=message):
        parse(data)


@pytest.mark.parametrize('setup, message', [
    (lambda d: (d / 'countries' / 'DE.json').rename(d / 'countries' / 'de.json'), '2-letter code in capitals'),
    (lambda d: (d / 'prices.json').write_text('{}'), 'Unknown file prices.json'),
    (lambda d: (d / 'verdict.json').unlink(), 'verdict.json is missing'),
    (lambda d: (d / 'system.json').write_text('{"panel_watt": 430,}'), 'system.json is not valid JSON'),
])
def test_file_mistakes_are_explained(data, setup, message):
    setup(data)
    with pytest.raises(SettingsError, match=message):
        parse(data)


def test_for_country():
    de = settings.for_country('de')
    assert de['has_profile'] and de['country_name'] == 'Germany' and de['prices']['currency'] == 'EUR'
    xx = settings.for_country('XX')
    assert not xx['has_profile'] and xx['country'] == 'XX' and xx['prices'] == parse(settings.DATA_DIR)['defaults']
    assert settings.for_country(None)['country'] is None


def test_live_reload_and_last_good_kept(data, monkeypatch):
    monkeypatch.setenv('SOLAR_DATA_DIR', str(data))
    settings._state.update(signature=None, settings=None, error=None)
    assert settings.current()['defaults']['electricity_price'] == 0.30

    def rewrite(name, text):
        path = data / name
        path.write_text(text)
        t = time.time() + 2  # make sure the change is visible even on coarse file clocks
        os.utime(path, (t, t))

    good = (data / 'defaults.json').read_text()
    rewrite('defaults.json', good.replace('0.30', '0.35'))
    assert settings.current()['defaults']['electricity_price'] == 0.35          # picked up without restart

    rewrite('countries/NL.json', '{"name": "Netherlands", "electricity_price": 0.28}')
    assert settings.for_country('NL')['prices']['electricity_price'] == 0.28   # new country file picked up

    rewrite('defaults.json', good.replace('0.30', 'oops'))
    assert settings.current()['defaults']['electricity_price'] == 0.35          # last good kept
    assert 'not valid JSON' in settings.error()

    from fastapi.testclient import TestClient
    from app.main import app
    assert 'not valid JSON' in TestClient(app).get('/healthz').json()['settings_error']

    settings._state.update(signature=None, settings=None, error=None)
