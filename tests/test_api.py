from fastapi.testclient import TestClient

from app import sources
from app.main import app

client = TestClient(app)


def test_index_and_assets():
    assert client.get('/').status_code == 200
    assert client.get('/static/vendor/leaflet/leaflet.js').status_code == 200
    assert client.get('/healthz').json() == {'ok': True}
    assert 'url' in client.get('/api/config').json()['tiles']


def test_analyze(offline):
    r = client.get('/api/analyze', params={'lat': 50.78, 'lon': 6.08, 'facing': 'best'})
    assert r.status_code == 200, r.text
    d = r.json()
    assert d['place']['address'].startswith('Markt 1')
    assert 1000 < d['main']['kwh'] < 1100
    assert len(d['main']['monthly']) == 12
    assert {x['key'] for x in d['directions']} == {'S', 'SE', 'SW', 'E', 'W', 'NE', 'NW', 'N', 'flat'}
    assert d['horizon']['terrain'] and d['horizon']['summer']
    assert len(d['climate']['monthly_temp']) == 12
    assert 0 < d['climate']['sunshine_variation_pct'] < 15
    assert d['place']['country'] == 'DE'
    assert d['settings']['country_name'] == 'Germany' and d['settings']['prices']['currency'] == 'EUR'


def test_system_losses_come_from_settings(offline, monkeypatch):
    from app import settings
    base = client.get('/api/analyze', params={'lat': 50.78, 'lon': 6.08, 'facing': 'S'}).json()['main']['kwh']
    original = settings.for_country

    def more_losses(code):
        cfg = original(code)
        cfg['system']['system_losses_pct'] = 24
        return cfg
    monkeypatch.setattr(settings, 'for_country', more_losses)
    more = client.get('/api/analyze', params={'lat': 50.78, 'lon': 6.08, 'facing': 'S'}).json()['main']['kwh']
    assert abs(more / base - 0.76 / 0.86) < 1e-6


def test_analyze_roof_direction(offline):
    south = client.get('/api/analyze', params={'lat': 50.78, 'lon': 6.08, 'facing': 'S', 'tilt': 35}).json()
    north = client.get('/api/analyze', params={'lat': 50.78, 'lon': 6.08, 'facing': 'N', 'tilt': 35}).json()
    assert north['main']['kwh'] < 0.6 * south['main']['kwh']
    assert south['main']['tilt'] == 35 and south['main']['azimuth'] == 0


def test_invalid_input():
    for params in ({'lat': 95, 'lon': 6}, {'lat': 50, 'lon': 6, 'facing': 'up'}, {'lat': 50, 'lon': 6, 'tilt': 120}, {}):
        r = client.get('/api/analyze', params=params)
        assert r.status_code == 422 and 'error' in r.json()


def test_point_at_sea(monkeypatch):
    def sea(*a, **k):
        raise sources.SourceError('Location over the sea. Please, select another location', user_error=True)
    monkeypatch.setattr(sources, 'monthly_history', sea)
    monkeypatch.setattr(sources, 'horizon', sea)
    monkeypatch.setattr(sources, 'address', lambda lat, lon: None)
    r = client.get('/api/analyze', params={'lat': 54.0, 'lon': -30.0})
    assert r.status_code == 400 and 'sea' in r.json()['error']


def test_service_down(monkeypatch, tmp_path):
    from app import analysis, config
    monkeypatch.setattr(config, 'CACHE_DIR', tmp_path)
    analysis._sites.clear()

    def down(*a, **k):
        raise sources.SourceError('The solar data service (PVGIS) is busy. Please try again in a moment.')
    monkeypatch.setattr(sources, 'tmy', down)
    monkeypatch.setattr(sources, 'monthly_history', down)
    monkeypatch.setattr(sources, 'horizon', down)
    monkeypatch.setattr(sources, 'address', lambda lat, lon: None)
    r = client.get('/api/analyze', params={'lat': 10.0, 'lon': 10.0})
    assert r.status_code == 503 and 'busy' in r.json()['error']


def test_search(offline):
    assert client.get('/api/search', params={'q': 'Aachen'}).json()[0]['name'] == 'Aachen, Germany'
    assert client.get('/api/search', params={'q': ''}).status_code == 422


def test_demo_pages():
    for page in ('shop', 'product', 'quote', 'checkout', 'account', 'help', 'assistant', 'admin'):
        r = client.get('/' + page)
        assert r.status_code == 200 and '/static/app.js' in r.text, page
    for name in ('products', 'customer', 'help', 'admin'):
        assert client.get('/static/demo/{}.json'.format(name)).status_code == 200
    assert client.get('/nope').status_code == 404
    assert client.get('/healthz').json() == {'ok': True}
