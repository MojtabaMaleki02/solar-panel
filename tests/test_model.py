'''The yield model against PVGIS's own calculator (recorded for Aachen, free-standing, 14% loss).'''
import pytest

from app.analysis import _monthly_sunshine
from app.model import Site, weather_from_tmy
from conftest import load

# (tilt, PVGIS azimuth) -> PVGIS PVcalc kWh per kWp per year
PVGIS_REFERENCE = {(35, 0): 1051.6, (39, -3): 1054.08, (0, 0): 877.5, (35, -90): 840.65, (35, 180): 551.99}
TOLERANCE = {(35, 0): 0.015, (39, -3): 0.015, (0, 0): 0.02, (35, -90): 0.04, (35, 180): 0.06}


@pytest.fixture(scope='module')
def site():
    d = load('tmy_aachen.json.gz')
    loc = d['inputs']['location']
    longterm = _monthly_sunshine(load('mrcalc_aachen.json'))
    return Site(loc['latitude'], loc['longitude'], loc['elevation'], weather_from_tmy(d),
                loc['irradiance_time_offset'], longterm)


@pytest.mark.parametrize('plane', PVGIS_REFERENCE)
def test_matches_pvgis(site, plane):
    ours, ref = site.yearly_kwh(*plane), PVGIS_REFERENCE[plane]
    assert abs(ours / ref - 1) <= TOLERANCE[plane], (plane, ours, ref)


def test_best_orientation_matches_pvgis(site):
    tilt, az = site.best_orientation()
    assert 34 <= tilt <= 43   # PVGIS: 39
    assert -10 <= az <= 10    # PVGIS: -3


def test_south_beats_other_directions(site):
    south = site.yearly_kwh(35, 0)
    for az in (-90, 90, 180, -135, 135):
        assert site.yearly_kwh(35, az) < south


def test_breakdown_is_consistent(site):
    a = site.analyse(35, 0)
    assert abs(sum(a['monthly']) - a['kwh']) < 1e-6 * a['kwh']
    assert max(a['monthly']) == max(a['monthly'][4:8])          # summer peak (May-Aug)
    assert all(len(v) == 24 for v in a['daily'].values())
    assert max(a['daily']['6']) > max(a['daily']['12'])           # June beats December
    assert -6 < a['losses']['angle'] < 0
    assert -10 < a['losses']['temperature'] < 0
    assert -30 < a['losses']['total'] < -15
