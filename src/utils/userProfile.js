'use strict';

const DEFAULT_COLOR = '#2563eb';
const COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const MAX_GRADIENT_COLORS = 4;

/** Campos de User que hacen falta para armar su perfil visible. */
const PROFILE_FIELDS = 'perfil color';

/** Fondo del avatar con solo sus campos conocidos, o `null` si no es válido. Nunca se acepta CSS. */
function parseBackground(fondo) {
  if (fondo?.tipo !== 'gradiente') return null;
  const { angulo } = fondo;
  const colores = Array.isArray(fondo.colores) ? [...fondo.colores] : [];
  const isValid = colores.length >= 2 && colores.length <= MAX_GRADIENT_COLORS
    && colores.every((color) => typeof color === 'string' && COLOR_PATTERN.test(color))
    && Number.isFinite(angulo) && angulo >= 0 && angulo <= 360;
  return isValid ? { tipo: 'gradiente', colores: colores.map((color) => color.toLowerCase()), angulo } : null;
}

/**
 * Cómo se identifica a la persona en todo el sistema (avatar, calendario y avisos).
 * Lo que se agregue a `User.perfil`, como una imagen, se publica desde aquí.
 * `color` va siempre (el calendario necesita uno sólido); `fondo`, solo si la persona eligió uno.
 * `color` fuera de `perfil` es el campo anterior: se lee hasta que la cuenta guarde uno nuevo.
 */
function getUserProfile(user) {
  const fondo = parseBackground(user?.perfil?.fondo);
  return {
    color: user?.perfil?.color || user?.color || DEFAULT_COLOR,
    ...(fondo ? { fondo } : {}),
  };
}

module.exports = { DEFAULT_COLOR, PROFILE_FIELDS, getUserProfile, parseBackground };
