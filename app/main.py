'''Solar check web app (FastAPI).'''
from typing import Literal

from fastapi import FastAPI, HTTPException, Query
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from . import config, settings, sources
from .analysis import analyse

WEB = config.ROOT / 'web'
Facing = Literal['best', 'flat', 'S', 'SE', 'SW', 'E', 'W', 'NE', 'NW', 'N']

app = FastAPI(title='Solar check', docs_url='/api/docs', redoc_url=None)
app.mount('/static', StaticFiles(directory=WEB / 'static'), name='static')


@app.exception_handler(sources.SourceError)
def source_error(request, exc):
    return JSONResponse({'error': str(exc)}, status_code=400 if exc.user_error else 503)


@app.get('/', include_in_schema=False)
def index():
    return FileResponse(WEB / 'index.html', headers={'Cache-Control': 'no-cache'})


@app.get('/healthz', include_in_schema=False)
def health():
    problem = settings.error()
    return {'ok': True, 'settings_error': problem} if problem else {'ok': True}


@app.get('/api/config')
def map_config():
    return {
        'tiles': {'url': config.TILE_URL, 'attribution': config.TILE_ATTRIBUTION,
                  'maxNativeZoom': config.TILE_MAX_NATIVE_ZOOM},
        'labels': config.LABELS_URL or None,
        'start': config.MAP_START,
        'settings': settings.for_country(None),
    }


@app.get('/api/analyze')
async def api_analyze(lat: float = Query(..., ge=-60, le=72), lon: float = Query(..., ge=-180, le=180),
                      facing: Facing = 'best', tilt: float = Query(35, ge=0, le=90)):
    '''Everything about one spot, per kWp of panels. Money is calculated in the browser.'''
    return await run_in_threadpool(analyse, round(lat, 5), round(lon, 5), facing, round(tilt))


@app.get('/api/search')
async def api_search(q: str = Query(..., min_length=2, max_length=200)):
    return await run_in_threadpool(sources.search, q)


@app.exception_handler(HTTPException)
def http_error(request, exc):
    return JSONResponse({'error': exc.detail}, status_code=exc.status_code)


@app.exception_handler(RequestValidationError)
def validation_error(request, exc):
    fields = ', '.join(str(e['loc'][-1]) for e in exc.errors())
    return JSONResponse({'error': 'Invalid input: {}.'.format(fields)}, status_code=422)
