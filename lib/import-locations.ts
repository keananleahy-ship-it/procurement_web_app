type ImportLocationFields = {
  locationId: number | null
  locationIds: number[] | null
}

// Locations a price-list import targets. An empty result means network-wide.
export function importLocationIds(imp: ImportLocationFields): number[] {
  if (imp.locationIds && imp.locationIds.length > 0) return imp.locationIds
  return imp.locationId ? [imp.locationId] : []
}

export function importLocationLabel(
  imp: ImportLocationFields,
  locationNames: Map<number, string>,
): string | null {
  const ids = importLocationIds(imp)
  if (ids.length === 0) return null
  return ids.map((id) => locationNames.get(id) ?? `#${id}`).join(', ')
}
