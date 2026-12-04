'''Settings, from environment variables (all optional).'''
import os
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent


def _env(name, default):
    return os.environ.get(name, default)


# Where downloaded weather, horizon and address data is cached
CACHE_DIR = pathlib.Path(_env('SOLAR_CACHE_DIR', str(ROOT / '.cache')))
CACHE_DAYS = int(_env('SOLAR_CACHE_DAYS', '180'))

# Data services
PVGIS_URL = _env('SOLAR_PVGIS_URL', 'https://re.jrc.ec.europa.eu/api/v5_3/')
PVGIS_MAX_PARALLEL = int(_env('SOLAR_PVGIS_MAX_PARALLEL', '8'))   # PVGIS allows 30 requests/second per IP
GEOCODER_URL = _env('SOLAR_GEOCODER_URL', 'https://nominatim.openstreetmap.org/')
# Public Nominatim allows at most 1 request per second; raise this for your own geocoder
GEOCODER_MIN_INTERVAL_S = float(_env('SOLAR_GEOCODER_MIN_INTERVAL_S', '1.0'))
USER_AGENT = _env('SOLAR_USER_AGENT', 'solar-check/3.0')

# Map shown in the browser. Before production, use imagery you are licensed to use
# (see README, "Before going live").
TILE_URL = _env('SOLAR_TILE_URL', 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}')
TILE_ATTRIBUTION = _env('SOLAR_TILE_ATTRIBUTION', 'Imagery &copy; Esri')
TILE_MAX_NATIVE_ZOOM = int(_env('SOLAR_TILE_MAX_NATIVE_ZOOM', '19'))
LABELS_URL = _env('SOLAR_LABELS_URL',
                  'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}')
MAP_START = [float(x) for x in _env('SOLAR_MAP_START', '50.7753,6.0839,16').split(',')]

# Langflow, which runs the AI features (see data/ai.json and docs/langflow-flows.md). Without a URL,
# every AI feature runs in demo mode. Keep the API key out of git: set it in the environment.
LANGFLOW_URL = _env('SOLAR_LANGFLOW_URL', '')
LANGFLOW_API_KEY = _env('SOLAR_LANGFLOW_API_KEY', '')
