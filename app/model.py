'''PV yield model for one location, built on pvlib.

Follows the PVGIS 5 method closely so results match PVGIS's own calculator:
  - weather: the PVGIS typical meteorological year (TMY), which already
    includes shading of direct sun by the terrain horizon
  - sun on the tilted panel: Perez transposition
  - reflection losses: Martin & Ruiz angle-of-incidence model
  - module temperature: Faiman model (PVGIS free-standing coefficients)
  - temperature and low-light efficiency: Huld model for crystalline silicon
  - system losses (cables, inverter, dirt): a fixed percentage

Azimuths use the PVGIS convention: 0 = south, -90 = east, 90 = west.
All yields are per 1 kWp of panels.
'''
import numpy as np
import pandas as pd
import pvlib

SYSTEM_LOSS = 0.14      # default; the app passes the value from data/system.json
ALBEDO = 0.2
FAIMAN_U0, FAIMAN_U1 = 26.9, 6.2   # PVGIS coefficients for free-standing / rack-mounted c-Si
PDC0 = 1000.0           # W, i.e. 1 kWp

DIRECTIONS = [('S', 'South', 0), ('SE', 'South-east', -45), ('SW', 'South-west', 45), ('E', 'East', -90),
              ('W', 'West', 90), ('NE', 'North-east', -135), ('NW', 'North-west', 135), ('N', 'North', 180)]
ASPECT = {k: a for k, _, a in DIRECTIONS}


def weather_from_tmy(tmy_json):
    '''DataFrame (UTC index) from a PVGIS TMY JSON response.'''
    rows = tmy_json['outputs']['tmy_hourly']
    df = pd.DataFrame(rows)
    df.index = pd.to_datetime(df['time(UTC)'], format='%Y%m%d:%H%M', utc=True)
    df = df.rename(columns={'G(h)': 'ghi', 'Gb(n)': 'dni', 'Gd(h)': 'dhi', 'T2m': 'temp_air', 'WS10m': 'wind_speed',
                            'RH': 'relative_humidity', 'SP': 'pressure'})
    return df[['ghi', 'dni', 'dhi', 'temp_air', 'wind_speed', 'relative_humidity', 'pressure']].astype(float)


class Site:
    '''A location with its weather; simulates any panel orientation quickly.'''

    def __init__(self, lat, lon, elevation, weather, time_offset_h=0.0, longterm_monthly_ghi=None):
        self.lat, self.lon, self.elevation = lat, lon, elevation
        weather = weather.copy()
        # The TMY stitches together single real months (e.g. April 2011, May 2019). Scale each
        # month's sunshine to its long-term average (2005-2023, kWh/m2) so a lucky or unlucky
        # month does not distort the monthly or yearly figures.
        if longterm_monthly_ghi:
            tmy_monthly = weather['ghi'].groupby(weather.index.month).sum() / 1000
            scale = pd.Series(weather.index.month, index=weather.index).map(
                lambda m: (longterm_monthly_ghi[m - 1] / tmy_monthly[m]) if tmy_monthly.get(m) else 1.0)
            for col in ('ghi', 'dni', 'dhi'):
                weather[col] *= scale
        self.weather = weather
        # PVGIS irradiance values belong to a moment shortly after the full hour
        times = weather.index + pd.to_timedelta(time_offset_h, unit='h')
        self.solpos = pvlib.solarposition.get_solarposition(times, lat, lon, altitude=elevation)
        self.solpos.index = weather.index
        self.dni_extra = pd.Series(pvlib.irradiance.get_extra_radiation(times).values, index=weather.index)
        self.airmass = pvlib.atmosphere.get_relative_airmass(self.solpos['apparent_zenith'])
        # Spectral effect of the light (humidity, air mass) on crystalline silicon panels
        am_abs = pvlib.atmosphere.get_absolute_airmass(self.airmass, weather['pressure'])
        pw = pvlib.atmosphere.gueymard94_pw(weather['temp_air'], weather['relative_humidity'])
        self.spectral = pd.Series(
            pvlib.spectrum.spectral_factor_firstsolar(pw, am_abs, module_type='monosi'), index=weather.index
        ).fillna(1.0).clip(0.8, 1.2)
        self._yearly_dc = {}  # (tilt, azimuth) -> kWh per kWp before system losses
        self._best = None
        self.month = weather.index.month
        # "sun time": hour of day shifted by longitude, so 12:00 is close to solar noon
        self.sun_hour = ((weather.index.hour + round(lon / 15)) % 24)

    def _run(self, tilt, azimuth):
        w = self.weather
        surface_azimuth = (azimuth + 180) % 360  # pvlib: 180 = south
        irr = pvlib.irradiance.get_total_irradiance(
            tilt, surface_azimuth, self.solpos['apparent_zenith'], self.solpos['azimuth'],
            w['dni'], w['ghi'], w['dhi'], dni_extra=self.dni_extra, airmass=self.airmass,
            albedo=ALBEDO, model='perez')
        irr = irr.fillna(0.0)
        aoi = pvlib.irradiance.aoi(tilt, surface_azimuth, self.solpos['apparent_zenith'], self.solpos['azimuth'])
        iam_beam = pvlib.iam.martin_ruiz(aoi)
        iam_diffuse = pvlib.iam.martin_ruiz_diffuse(tilt)
        if isinstance(iam_diffuse, dict):  # pvlib >= 0.13 returns a dict
            iam_sky, iam_ground = iam_diffuse['sky'], iam_diffuse['ground']
        else:
            iam_sky, iam_ground = iam_diffuse
        reflected = (irr['poa_direct'] * iam_beam + irr['poa_sky_diffuse'] * iam_sky
                     + irr['poa_ground_diffuse'] * iam_ground).clip(lower=0).fillna(0.0)
        effective = reflected * self.spectral
        temp_mod = pvlib.temperature.faiman(irr['poa_global'], w['temp_air'], w['wind_speed'], u0=FAIMAN_U0, u1=FAIMAN_U1)
        pdc = pvlib.pvarray.huld(effective, temp_mod, PDC0, cell_type='csi', k_version='pvgis5')
        pdc = pd.Series(np.nan_to_num(np.asarray(pdc, dtype=float)), index=w.index).clip(lower=0)
        return {'poa': irr['poa_global'], 'reflected': reflected, 'effective': effective, 'pdc': pdc}

    def yearly_kwh(self, tilt, azimuth, loss=SYSTEM_LOSS):
        '''kWh per kWp per year after system losses (loss is a fraction, e.g. 0.14).'''
        key = (round(tilt, 1), round(azimuth, 1))
        if key not in self._yearly_dc:
            self._yearly_dc[key] = float(self._run(*key)['pdc'].sum() / 1000)
        return self._yearly_dc[key] * (1 - loss)

    def analyse(self, tilt, azimuth, loss=SYSTEM_LOSS):
        '''Full breakdown for one orientation, per kWp.'''
        r = self._run(round(tilt, 1), round(azimuth, 1))
        ac = r['pdc'] * (1 - loss)
        poa, refl, eff, pdc, pac = r['poa'].sum(), r['reflected'].sum(), r['effective'].sum(), r['pdc'].sum(), ac.sum()
        monthly = ac.groupby(self.month).sum() / 1000
        daily = ac.groupby([self.month, self.sun_hour]).mean()  # W per kWp, average for each hour of day
        return {
            'kwh': float(pac / 1000),
            'monthly': [float(monthly.get(m, 0.0)) for m in range(1, 13)],
            'sun_kwh_m2': float(poa / 1000),
            'losses': {
                'angle': pct(refl, poa),
                'spectrum': pct(eff, refl),
                'temperature': pct(pdc, eff * PDC0 / 1000),
                'system': -loss * 100,
                'total': pct(pac, poa * PDC0 / 1000),
            },
            'daily': {str(m): [float(daily.get((m, h), 0.0)) for h in range(24)] for m in range(1, 13)},
            'tilt': tilt,
            'azimuth': azimuth,
        }

    def best_orientation(self):
        '''Tilt and azimuth with the highest yearly yield (tilt, then azimuth, then tilt again).'''
        if self._best is None:
            facing = 0 if self.lat >= 0 else 180  # towards the equator
            tilt = max(range(0, 71, 5), key=lambda t: self.yearly_kwh(t, facing))
            az = max(range(facing - 45, facing + 46, 5), key=lambda a: self.yearly_kwh(tilt, a))
            tilt = max(range(max(0, tilt - 4), min(90, tilt + 4) + 1), key=lambda t: self.yearly_kwh(t, az))
            az = ((az + 180) % 360) - 180
            self._best = (tilt, az)
        return self._best

    def monthly_temperature(self):
        t = self.weather['temp_air'].groupby(self.month).mean()
        return [float(t.get(m)) for m in range(1, 13)]


def pct(part, whole):
    return float((part / whole - 1) * 100) if whole else 0.0
