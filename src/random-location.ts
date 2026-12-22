import { LOCATIONS, type Location } from './constants.js';
import { horizontalGeoDistanceMeters } from './geo.js';

/** Places worth seeing from the air. Random coordinates would mostly be ocean. */
export const RANDOM_LOCATIONS: readonly Location[] = [
  ...Object.values(LOCATIONS),
  { lat: 52.3676, lng: 4.9041, name: 'Amsterdam' },
  { lat: 37.9715, lng: 23.7267, name: 'Athens' },
  { lat: -36.8485, lng: 174.7633, name: 'Auckland' },
  { lat: 13.7563, lng: 100.5018, name: 'Bangkok' },
  { lat: 41.3851, lng: 2.1734, name: 'Barcelona' },
  { lat: -34.6037, lng: -58.3816, name: 'Buenos Aires' },
  { lat: -33.9249, lng: 18.4241, name: 'Cape Town' },
  { lat: 29.9792, lng: 31.1342, name: 'Giza' },
  { lat: 36.0544, lng: -112.1401, name: 'Grand Canyon' },
  { lat: 22.2855, lng: 114.1577, name: 'Hong Kong' },
  { lat: 21.2793, lng: -157.8292, name: 'Honolulu' },
  { lat: 41.0082, lng: 28.9784, name: 'Istanbul' },
  { lat: 35.0116, lng: 135.7681, name: 'Kyoto' },
  { lat: 36.1147, lng: -115.1728, name: 'Las Vegas' },
  { lat: 31.6295, lng: -7.9811, name: 'Marrakesh' },
  { lat: 19.4326, lng: -99.1332, name: 'Mexico City' },
  { lat: 18.9388, lng: 72.8354, name: 'Mumbai' },
  { lat: -1.2864, lng: 36.8172, name: 'Nairobi' },
  { lat: 43.0828, lng: -79.0742, name: 'Niagara Falls' },
  { lat: 48.8584, lng: 2.2945, name: 'Paris' },
  { lat: 50.0875, lng: 14.4213, name: 'Prague' },
  { lat: -45.0312, lng: 168.6626, name: 'Queenstown' },
  { lat: 64.1466, lng: -21.9426, name: 'Reykjavik' },
  { lat: -22.9711, lng: -43.1822, name: 'Rio de Janeiro' },
  { lat: 41.8902, lng: 12.4922, name: 'Rome' },
  { lat: 47.6205, lng: -122.3493, name: 'Seattle' },
  { lat: 37.5512, lng: 126.9882, name: 'Seoul' },
  { lat: 1.2834, lng: 103.8607, name: 'Singapore' },
  { lat: 59.3251, lng: 18.0711, name: 'Stockholm' },
  { lat: -33.8568, lng: 151.2153, name: 'Sydney' },
  { lat: 43.6426, lng: -79.3871, name: 'Toronto' },
  { lat: 49.2827, lng: -123.1207, name: 'Vancouver' },
  { lat: 45.4340, lng: 12.3388, name: 'Venice' },
];

const MIN_JUMP_METERS = 50_000;

/** Pick a place that is not where the plane already is. */
export function pickRandomLocation(
  current: { lat: number; lng: number } | null,
  randomValue: number = Math.random()
): Location {
  const candidates = current
    ? RANDOM_LOCATIONS.filter(
        location => horizontalGeoDistanceMeters(current, location) >= MIN_JUMP_METERS
      )
    : RANDOM_LOCATIONS;
  return candidates[Math.min(candidates.length - 1, Math.floor(randomValue * candidates.length))];
}
