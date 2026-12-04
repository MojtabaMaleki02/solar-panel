# Solar check

Draw the surface you want to cover with solar panels on a satellite map (a box, or any shape), or just click a roof, and see whether it's a good idea: how many panels fit, a verdict, payback time, a full cost and income breakdown over 25 years, yearly electricity, CO₂, the best roof direction and angle, monthly and hourly production, shading from hills, climate and losses.

### How the drawn surface becomes a system

The map shows a roof from above, so a sloped roof's real surface is larger: outline area ÷ cos(tilt). Of that, a usable share (default 80%, adjustable) leaves room for edges, chimneys and walkways. The panel count is the usable area divided by the area of one panel (430 W, 1.95 m²), and the system size follows from it.

## Run it

**On a Mac:** double-click `Start Solar Check.command`. The first start sets itself up (a minute or two), and then it opens in your browser.

**Anywhere else, with Python 3.11 or newer:**

```
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python -m app          # opens http://127.0.0.1:8090/
```

**With Docker:**

```
docker build -t solar-check .
docker run -p 8000:8000 -v solar-cache:/data solar-check      # http://localhost:8000/
```

No API keys are needed.

## Changing prices and assumptions

Everything the money and the verdict depend on is in **`settings.toml`**, with a comment on every line:

- **Prices:** electricity price and its yearly rise, feed-in tariff, share used at home, installation cost per kWp, maintenance, grid CO₂, currency.
- **Countries:** any price can be set per country, e.g. `[countries.NL]`. The app picks the country from where the user clicks (from the address lookup). Countries without a section use `[defaults]`, and the page tells the user so.
- **System:** panel power and size, usable share of a drawn surface, lifetime, yearly degradation, system losses.
- **Verdict:** the yield and payback limits for "Good place for solar" and "Worth considering".

Edit and save: the running app uses the new values within a second, without a restart. Mistakes (a misspelt name, an impossible value, a missing quote) are caught; the app keeps the last good settings and `/healthz` says what is wrong and where. Run `pytest tests/test_settings.py` to check a file before deploying it.

To use a settings file elsewhere (for example a mounted volume in Docker), set `SOLAR_SETTINGS_FILE=/path/to/settings.toml`.

Users can still change prices in the page for their own calculation; their changes stay in their browser and a **Reset** link brings back the values from `settings.toml`.

## How it works

1. The first time anyone looks at an area (about 1 km), the server downloads from [PVGIS](https://re.jrc.ec.europa.eu/pvg_tools/) (EU Joint Research Centre, free):
   - a **typical year** of hourly weather (sunshine, temperature, wind, humidity), already including terrain shading,
   - the **monthly sunshine for every year since 2005**, used to correct the typical year to the long-term average and to show year-to-year variation,
   - the **horizon** profile around the spot.

   Everything is cached on disk (`.cache/`, 180 days), so later clicks nearby are instant and PVGIS is not asked again.
2. The server simulates the panels hour by hour with [pvlib](https://pvlib-python.readthedocs.io/), following the PVGIS method: Perez sky model, Martin–Ruiz reflection losses, First Solar spectral correction, Faiman module temperature, Huld efficiency model for crystalline silicon, and 14% system losses (cables, inverter, dirt). It finds the best tilt and direction and compares all roof directions.
3. The browser calculates the money year by year from the prices in `settings.toml` for that country (or the user's own changes): system size or drawn surface, electricity price and its yearly rise, share used at home, feed-in tariff, cost per kWp, maintenance and insurance as a yearly share of the cost, grid CO₂. Changing them in the page is instant. Panels lose 0.5% a year over 25 years. Results: installation cost, first-year savings, sales, maintenance and net income, 25-year income, profit, return on investment, the cost per kWh of the solar electricity, and the payback year. Subsidies, loans, taxes and discounting are not included.

## Accuracy

Yearly yield compared with PVGIS's own calculator for Aachen (tested in `tests/test_model.py`):

| Roof | Solar check | PVGIS | Difference |
|---|---|---|---|
| South, 35° | 1,047 kWh/kWp | 1,052 | −0.4% |
| Best angle | 1,048 | 1,054 | −0.5% |
| Flat | 869 | 878 | −1.0% |
| East, 35° | 819 | 841 | −2.6% |
| North, 35° | 526 | 552 | −4.8% |

Madrid (best angle) matches PVGIS within 0.1%. In Europe, Africa and most of Asia PVGIS uses satellite data (SARAH); in the Americas and Australia it falls back to the coarser ERA5 data, where we found differences of about 5%.

What the model does **not** include: shade from nearby buildings and trees, snow, roof obstacles, and the exact usable roof area. Check shading on the satellite view.

## Configuration

All optional, as environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `SOLAR_SETTINGS_FILE` | `settings.toml` | Prices and assumptions (see above) |
| `SOLAR_CACHE_DIR` | `.cache` | Where downloaded data is cached |
| `SOLAR_CACHE_DAYS` | `180` | How long cached data is kept |
| `SOLAR_TILE_URL`, `SOLAR_TILE_ATTRIBUTION`, `SOLAR_TILE_MAX_NATIVE_ZOOM` | Esri World Imagery | Satellite map tiles |
| `SOLAR_LABELS_URL` | Esri place names | Label layer on top (empty to hide) |
| `SOLAR_MAP_START` | `50.7753,6.0839,16` | Map start: lat,lon,zoom |
| `SOLAR_GEOCODER_URL` | public Nominatim | Address search service |
| `SOLAR_GEOCODER_MIN_INTERVAL_S` | `1.0` | Pause between address requests |
| `SOLAR_PVGIS_MAX_PARALLEL` | `8` | Parallel requests to PVGIS |
| `SOLAR_USER_AGENT` | `solar-check/3.0` | Sent to the data services |

## Before going live

- **Satellite map:** Esri World Imagery requires an Esri account for production use. Switch `SOLAR_TILE_URL` to imagery you are licensed to use, for example a state's open aerial photos (in Germany most states publish them as open data) or a paid provider.
- **Address search:** public Nominatim allows at most 1 request per second and no heavy use. Run your own geocoder (Nominatim or Photon) or use a paid one, and set `SOLAR_GEOCODER_URL`.
- **Hosting:** put it behind HTTPS (a reverse proxy such as Caddy or nginx), keep the `/data` volume so the cache survives restarts, and add rate limiting and monitoring.
- **Legal:** results are estimates, not financial advice; say so on the page in your own terms. Credit PVGIS (© European Union) and the map providers.

## Development

```
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/pytest
```

Tests run offline from recorded PVGIS answers in `tests/fixtures/`. The API is documented at `/api/docs` while the app runs.

Code: `settings.toml` (prices and assumptions), `app/settings.py` (reads and checks them), `app/model.py` (yield model), `app/analysis.py` (puts one analysis together), `app/sources.py` (PVGIS and geocoder, with caching and limits), `app/main.py` (web API), `web/index.html` (the page).
