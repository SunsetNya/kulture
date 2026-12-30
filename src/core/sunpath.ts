// Dónde está el sol a una hora: de la hora solar, el día del año y la latitud a su altura y su rumbo. A las 12 está en lo más alto. Con la longitud del sitio y
// su huso, la hora es la del reloj de allí.

import type { SkySun } from "./scene.ts"

const DEG = Math.PI / 180
/** Lo que se inclina la Tierra ese día, en grados (serie de Spencer: se desvía menos de 0,04°). */
export function declination(day: number): number {
  const g = (2 * Math.PI * (day - 1)) / 365
  return (0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g)) / DEG
}
/** Los minutos que el sol va por delante del reloj ese día (serie de Spencer): de −14 en febrero a +16 en noviembre. */
export function ahead(day: number): number {
  const g = (2 * Math.PI * (day - 1)) / 365
  return 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g))
}
/** De la hora del reloj a la del sol. Sin longitud ya es la del sol. */
export const solarHour = ({ hour, day, longitude, utc }: NonNullable<SkySun["when"]>): number => (longitude === undefined ? hour : hour + (4 * longitude + ahead(day)) / 60 - (utc ?? Math.round(longitude / 15)))
/** Altura y rumbo del sol, con el convenio de la escena: 0 de frente (−Y), 90 por la derecha. `north`: hacia qué rumbo está el norte (180: al fondo, +Y, como en un mapa). */
export function sunAt(when: NonNullable<SkySun["when"]>): { elevation: number; azimuth: number } {
  const { day, latitude, north } = when, hour = solarHour(when)
  const d = declination(day) * DEG, f = latitude * DEG, h = (hour - 12) * 15 * DEG
  const x = -Math.cos(d) * Math.sin(h), y = Math.cos(f) * Math.sin(d) - Math.sin(f) * Math.cos(d) * Math.cos(h), z = Math.sin(f) * Math.sin(d) + Math.cos(f) * Math.cos(d) * Math.cos(h)
  const east = Math.atan2(x, y) / DEG, azimuth = ((((north - east) % 360) + 540) % 360) - 180
  // Más abajo ya es noche cerrada: el cielo no cambia
  return { elevation: Math.max(-18, Math.asin(Math.max(-1, Math.min(1, z))) / DEG), azimuth }
}
/** Un sol puesto por la hora, con la altura y el rumbo que le tocan. */
export const timedSun = (s: SkySun): SkySun => (s.when ? { ...s, ...sunAt(s.when) } : s)
