export const hourMarkSolarSystemBodies = [
  { key: "sun", name: "Sun" },
  { key: "moon", name: "Moon" },
  { key: "venus", name: "Venus" },
  { key: "mars", name: "Mars" },
  { key: "jupiter", name: "Jupiter" },
  { key: "saturn", name: "Saturn" },
];

// Bright Star Catalogue order supplies the ranks when a star is absent from the sky response.
export const hourMarkStars: { key: string; name: string; rank?: number; useConstellationLabel?: boolean }[] = [
  { key: "HR 2491", name: "Sirius", rank: 1 },
  { key: "HR 2326", name: "Canopus", rank: 2 },
  { key: "HR 5340", name: "Arcturus", rank: 3 },
  { key: "HR 5459", name: "Rigil Kentaurus", rank: 4 },
  { key: "HR 7001", name: "Vega", rank: 5 },
  { key: "HR 1708", name: "Capella", rank: 6 },
  { key: "HR 1713", name: "Rigel", rank: 7 },
  { key: "HR 2943", name: "Procyon", rank: 8 },
  { key: "HR 472", name: "Achernar", rank: 9 },
  { key: "HR 2061", name: "Betelgeuse", rank: 10 },
  { key: "HR 4301", name: "Ursa Major", useConstellationLabel: true },
  { key: "HR 168", name: "Cassiopeia", useConstellationLabel: true },
];

export function getStarFill(baseFill: string, magnitudeRank: number | undefined, maxRank: number): string {
  const rank = Number(magnitudeRank);
  if (!Number.isFinite(rank)) return "gray";
  return rank > maxRank ? "lightblue" : baseFill;
}

export function radiusFromMagnitude(mag: number): number {
  const minMag = -1.46; // Brightest star (Sirius).
  const maxMag = 5.17; // Limiting magnitude for display.
  const minRadius = 3;
  const maxRadius = 20;
  const magRange = maxMag - minMag;
  const radRange = maxRadius - minRadius;

  const radius = maxRadius - (mag - minMag) * radRange / magRange;
  const clampedRad = Math.min(Math.max(radius, minRadius), maxRadius);

  return clampedRad;
}

export function getSkyColorFromArtifae(angle: number): string {
  if (angle < -18) return "#000000"; // deep night
  if (angle < -12) return "#00051b"; // astronomical twilight
  if (angle < -6) return "#01266c"; // nautical twilight
  if (angle < 0) return "#1e1e6e"; // civil twilight
  if (angle < 6) return "#46148c"; // sunrise/sunset
  return "#000fda"; // day
}

export const bodyStyleMap: { [key: string]: { fill: string; radius: number; stroke?: string } } = {
  sun: { fill: "yellow", radius: 80 },
  moon: { fill: "#e8e8e8", radius: 80 },
  mercury: { fill: "#b0b0b0", radius: 25 },
  venus: { fill: "#e6c07b", radius: 25 },
  mars: { fill: "#d95f02", radius: 25 },
  jupiter: { fill: "#c49c94", radius: 25 },
  saturn: { fill: "#deb887", radius: 25 },
  uranus: { fill: "#76d7ea", radius: 25 },
  neptune: { fill: "#4169e1", radius: 25 },
};
