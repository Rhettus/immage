// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

//! The name of the place a photo was taken, without a network.
//!
//! The table in `data/places.tsv` holds the places of more than 5,000 people
//! (and some smaller seats of government) from GeoNames, CC BY 4.0. Regenerate
//! it with `app/scripts/places/build_places.py`.

use std::sync::LazyLock;

/// What a position is near. Either part can be unknown.
#[derive(Debug, PartialEq, Eq)]
pub struct Found {
    pub name: Option<&'static str>,
    /// ISO 3166 two-letter code.
    pub country: Option<&'static str>,
}

/// Farthest a place may be and still name the photo.
const NAME_KM: f64 = 50.0;
/// Farthest a place may be and still tell the country; beyond it is open sea.
const COUNTRY_KM: f64 = 300.0;
const EARTH_KM: f64 = 6371.0;

struct Place {
    name: &'static str,
    country: &'static str,
    latitude: f32,
    longitude: f32,
    /// How far the place's name reaches, see `reach_km`.
    reach: f32,
}

/// Places ordered by 1-degree cell; `starts[cell]..starts[cell + 1]` are the
/// places of one cell.
struct Index {
    places: Vec<Place>,
    starts: Vec<u32>,
}

/// A bigger place is known by its name farther out: about 2 km for 5,000
/// people, 5 km for 100,000, 14 km for 3 million.
fn reach_km(population: u32) -> f32 {
    (0.1 * f64::from(population).powf(0.33)).clamp(1.0, 25.0) as f32
}

fn row(latitude: f64) -> usize {
    ((latitude + 90.0).floor() as usize).min(179)
}

/// Columns count east from 180 west and wrap around.
fn column(degrees_east: i32) -> usize {
    (degrees_east + 180).rem_euclid(360) as usize
}

fn cell(latitude: f64, longitude: f64) -> usize {
    row(latitude) * 360 + column(longitude.floor() as i32)
}

fn parse(line: &'static str) -> Option<Place> {
    let mut fields = line.split('\t');
    let name = fields.next()?;
    let latitude = fields.next()?.parse().ok()?;
    let longitude = fields.next()?.parse().ok()?;
    let country = fields.next()?;
    let population = fields.next()?.parse().ok()?;
    Some(Place {
        name,
        country,
        latitude,
        longitude,
        reach: reach_km(population),
    })
}

static INDEX: LazyLock<Index> = LazyLock::new(|| {
    let table = include_str!("../data/places.tsv");
    let mut places: Vec<Place> = table
        .lines()
        .filter(|line| !line.starts_with('#'))
        .filter_map(parse)
        .collect();
    let cell_of = |p: &Place| cell(p.latitude.into(), p.longitude.into());
    places.sort_by_cached_key(cell_of);
    let mut starts = vec![0u32; 180 * 360 + 1];
    for place in &places {
        starts[cell_of(place) + 1] += 1;
    }
    for i in 1..starts.len() {
        starts[i] += starts[i - 1];
    }
    Index { places, starts }
});

/// Great-circle distance (haversine).
fn distance_km(latitude: f64, longitude: f64, place: &Place) -> f64 {
    let a = latitude.to_radians();
    let b = f64::from(place.latitude).to_radians();
    let north = ((b - a) / 2.0).sin();
    let east = ((f64::from(place.longitude) - longitude).to_radians() / 2.0).sin();
    let h = north * north + a.cos() * b.cos() * east * east;
    2.0 * EARTH_KM * h.sqrt().min(1.0).asin()
}

/// Calls `visit` with every place within `km`, and its distance.
fn within(latitude: f64, longitude: f64, km: f64, mut visit: impl FnMut(&'static Place, f64)) {
    let index: &'static Index = &INDEX;
    let angle = km / EARTH_KM;
    let south = row((latitude - angle.to_degrees()).max(-90.0));
    let north = row((latitude + angle.to_degrees()).min(90.0));
    // A longitude degree shrinks toward the poles, so the circle spans more of
    // them there, and all of them once it contains a pole.
    let spread = angle.sin() / latitude.to_radians().cos();
    let (west, east) = if spread < 1.0 {
        let half = spread.asin().to_degrees();
        (
            (longitude - half).floor() as i32,
            (longitude + half).floor() as i32,
        )
    } else {
        (-180, 179)
    };
    for row in south..=north {
        for degrees in west..=east.min(west + 359) {
            let cell = row * 360 + column(degrees);
            let range = index.starts[cell] as usize..index.starts[cell + 1] as usize;
            for place in &index.places[range] {
                let distance = distance_km(latitude, longitude, place);
                if distance <= km {
                    visit(place, distance);
                }
            }
        }
    }
}

/// The place a person would name for this position.
///
/// Among the places within 50 km the lowest `distance² / reach` wins. The
/// square keeps a close village ahead of a far metropolis, and the reach lets a
/// city claim its outskirts from a village about as far away.
pub fn nearest(latitude: f64, longitude: f64) -> Found {
    let mut found = Found {
        name: None,
        country: None,
    };
    // NaN is in no range.
    if !(-90.0..=90.0).contains(&latitude) || !(-180.0..=180.0).contains(&longitude) {
        return found;
    }
    let mut best = f64::INFINITY;
    within(latitude, longitude, NAME_KM, |place, distance| {
        let score = distance * distance / f64::from(place.reach);
        if score < best {
            best = score;
            found = Found {
                name: Some(place.name),
                country: Some(place.country),
            };
        }
    });
    if found.name.is_none() {
        let mut closest = f64::INFINITY;
        within(latitude, longitude, COUNTRY_KM, |place, distance| {
            if distance < closest {
                closest = distance;
                found.country = Some(place.country);
            }
        });
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    fn check(latitude: f64, longitude: f64, name: &str, country: &str) {
        let found = nearest(latitude, longitude);
        assert_eq!(
            (found.name, found.country),
            (Some(name), Some(country)),
            "at {latitude}, {longitude}"
        );
    }

    const NOTHING: Found = Found {
        name: None,
        country: None,
    };

    #[test]
    fn cities() {
        check(38.72, -9.14, "Lisbon", "PT");
        check(31.63, -7.99, "Marrakesh", "MA");
        check(30.04, 31.24, "Cairo", "EG");
        check(64.14, -21.9, "Reykjavík", "IS");
        check(-18.14, 178.44, "Suva", "FJ");
        check(78.22, 15.65, "Longyearbyen", "SJ");
        check(48.8606, 2.3376, "Paris", "FR");
    }

    #[test]
    fn towns_and_outskirts() {
        // Beside a metropolis, and a town of its own farther out.
        check(38.75, -9.23, "Amadora", "PT");
        check(38.70, -9.42, "Cascais", "PT");
        // Several kilometers from the center of a big city.
        check(30.06, 31.32, "Cairo", "EG");
        check(31.67, -8.02, "Marrakesh", "MA");
    }

    #[test]
    fn across_the_date_line() {
        // Taveuni; the nearest places are west of 180.
        let west = nearest(-16.8, 179.99);
        let east = nearest(-16.8, -179.99);
        assert_eq!(west.country, Some("FJ"));
        assert_eq!(east, west);
        let mut longitudes = Vec::new();
        within(-16.8, -179.99, COUNTRY_KM, |place, _| {
            longitudes.push(place.longitude);
        });
        assert!(longitudes.iter().any(|&longitude| longitude > 179.0));
    }

    #[test]
    fn matches_a_full_scan() {
        let positions = [
            (78.9, 11.9),
            (69.65, 18.96),
            (-54.8, -68.3),
            (-16.5, -179.9),
            (89.9, 0.0),
            (-90.0, 180.0),
            (90.0, -180.0),
        ];
        for (latitude, longitude) in positions {
            for km in [NAME_KM, COUNTRY_KM, 3000.0] {
                let mut found = 0;
                within(latitude, longitude, km, |_, _| found += 1);
                let all = INDEX
                    .places
                    .iter()
                    .filter(|place| distance_km(latitude, longitude, place) <= km)
                    .count();
                assert_eq!(found, all, "{km} km from {latitude}, {longitude}");
            }
        }
    }

    #[test]
    fn country_without_a_name() {
        // Western desert of Egypt.
        let found = nearest(24.0, 27.5);
        assert_eq!(found.name, None);
        assert_eq!(found.country, Some("EG"));
    }

    #[test]
    fn nowhere() {
        assert_eq!(nearest(-90.0, 0.0), NOTHING);
        assert_eq!(nearest(90.0, 0.0), NOTHING);
        assert_eq!(nearest(0.0, -140.0), NOTHING);
        assert_eq!(nearest(f64::NAN, 0.0), NOTHING);
        assert_eq!(nearest(0.0, f64::INFINITY), NOTHING);
        assert_eq!(nearest(91.0, 0.0), NOTHING);
        assert_eq!(nearest(0.0, 181.0), NOTHING);
    }

    #[test]
    fn timing() {
        let start = Instant::now();
        LazyLock::force(&INDEX);
        let build = start.elapsed();
        let start = Instant::now();
        for i in 0..1000 {
            let step = f64::from(i) / 1000.0;
            std::hint::black_box(nearest(35.0 + 20.0 * step, -10.0 + 40.0 * step));
        }
        println!(
            "{} places, index {build:?}, 1000 lookups {:?}",
            INDEX.places.len(),
            start.elapsed()
        );
    }
}
