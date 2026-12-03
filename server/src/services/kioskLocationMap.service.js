function placeName(results, types) {
  for (const type of types) {
    for (const result of results) {
      const component = result.address_components?.find((part) => part.types?.includes(type));
      const name = component?.long_name?.trim();
      if (name) return name;
    }
  }
  return null;
}

export async function buildKioskLocationPreview(
  { latitude, longitude, accuracyMeters },
  { embedKey, geocodingKey, fetchMap = fetch } = {},
) {
  if (!embedKey) return null;
  const coordinates = `${latitude},${longitude}`;
  const mapUrl = new URL('https://www.google.com/maps/embed/v1/place');
  mapUrl.search = new URLSearchParams({
    key: embedKey, q: coordinates, language: 'es', zoom: accuracyMeters > 500 ? '13' : '16',
  });
  const preview = { mapUrl: mapUrl.href, area: null };
  if (!geocodingKey) return preview;

  const lookup = new URL('https://maps.googleapis.com/maps/api/geocode/json');
  lookup.search = new URLSearchParams({ key: geocodingKey, latlng: coordinates, language: 'es' });
  try {
    const response = await fetchMap(lookup, { signal: AbortSignal.timeout(2_500), redirect: 'error' });
    if (!response.ok) return preview;
    const { status, results } = await response.json();
    if (status !== 'OK' || !Array.isArray(results)) return preview;
    const neighborhood = accuracyMeters <= 500 && placeName(results, ['neighborhood', 'sublocality_level_1', 'sublocality']);
    const municipality = placeName(results, ['administrative_area_level_2', 'locality', 'postal_town']);
    const names = [...new Set([neighborhood, municipality].filter(Boolean))];
    if (names.length) preview.area = names.join(' · ');
  } catch {
    // Un fallo al buscar la zona mantiene disponible el mapa.
  }
  return preview;
}
