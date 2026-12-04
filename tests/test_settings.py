import os
import time

import pytest

from app import settings
from app.settings import SettingsError, parse

GOOD = (settings.PATH).read_text()


def test_shipped_file_is_valid():
    s = parse(GOOD)
    assert s['defaults']['currency'] == 'EUR'
    assert 'DE' in s['countries']


def test_country_overrides_defaults():
    s = parse(GOOD + '\n[countries.CH]\nname = "Switzerland"\ncurrency = "CHF"\nelectricity_price = 0.27\n')
    ch = s['countries']['CH']
    assert ch == {'name': 'Switzerland', 'currency': 'CHF', 'electricity_price': 0.27}


@pytest.mark.parametrize('broken, message', [
    (GOOD.replace('feed_in_tariff =', 'feedin_tariff ='), 'Unknown setting "feedin_tariff"'),
    (GOOD.replace('electricity_price = 0.30', 'electricity_price = -1'), 'between'),
    (GOOD.replace('currency = "EUR"', 'currency = "euro"'), '3-letter code'),
    (GOOD.replace('lifetime_years = 25', 'lifetime_years = 25.5'), 'whole number'),
    (GOOD.replace('maintenance_pct = 1.0', 'maintenance_pct = "1"'), 'must be a number'),
    (GOOD.replace('[countries.DE]', '[countries.de]'), '2-letter code in capitals'),
    (GOOD.replace('panel_watt = 430', ''), 'missing: panel_watt'),
    (GOOD.replace('good_min_yield = 900', 'good_min_yield = 500'), 'looser'),
    (GOOD + '\n[prices]\nx = 1\n', 'Unknown section'),
    (GOOD.replace('[system]', '[system'), 'not valid'),
])
def test_mistakes_are_explained(broken, message):
    with pytest.raises(SettingsError, match=message):
        parse(broken)


def test_for_country():
    de = settings.for_country('de')
    assert de['has_profile'] and de['country_name'] == 'Germany' and de['prices']['currency'] == 'EUR'
    xx = settings.for_country('XX')
    assert not xx['has_profile'] and xx['country'] == 'XX' and xx['prices'] == parse(GOOD)['defaults']
    assert settings.for_country(None)['country'] is None


def test_live_reload_and_last_good_kept(tmp_path, monkeypatch):
    path = tmp_path / 'settings.toml'
    path.write_text(GOOD)
    monkeypatch.setenv('SOLAR_SETTINGS_FILE', str(path))
    settings._state.update(mtime=None, path=None, settings=None, error=None)
    assert settings.current()['defaults']['electricity_price'] == 0.30

    def rewrite(text):
        path.write_text(text)
        t = time.time() + 2  # make sure the change is visible even on coarse file clocks
        os.utime(path, (t, t))

    rewrite(GOOD.replace('electricity_price = 0.30', 'electricity_price = 0.35'))
    assert settings.current()['defaults']['electricity_price'] == 0.35          # picked up without restart

    rewrite(GOOD.replace('electricity_price = 0.30', 'electricity_price = oops'))
    assert settings.current()['defaults']['electricity_price'] == 0.35          # last good kept
    assert 'not valid' in settings.error()

    from fastapi.testclient import TestClient
    from app.main import app
    assert 'not valid' in TestClient(app).get('/healthz').json()['settings_error']

    settings._state.update(mtime=None, path=None, settings=None, error=None)
