import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeLocation, metroOfLocation, canonicalOfferLocation } from '../lib/location-normalize.mjs';

const loc = (s) => normalizeLocation(s).location;

test('US places become "City, ST"', () => {
  for (const v of ['Chicago', 'Chicago IL', 'Chicago, IL', 'Chicago, Illinois', 'Chicago, Illinois, United States',
    'Chicago IL USA', 'IL - Chicago', 'US - Chicago', 'Chi', 'Chicago Loop', 'Greater Chicago Area', 'CHICAGO, IL, USA']) {
    assert.equal(loc(v), 'Chicago, IL', v);
  }
  assert.equal(loc('New York City'), 'New York, NY');
  assert.equal(loc('PA - Pittsburgh (15222)'), 'Pittsburgh, PA');
  assert.equal(loc('Kansas City, Missouri, 64106'), 'Kansas City, MO');
  assert.equal(loc('Evanston, Illinois, United States'), 'Evanston, IL');
});

test('non-US places become "City, Country"; city-states are the name alone', () => {
  assert.equal(loc('Toronto, ON, CAN'), 'Toronto, Canada');
  assert.equal(loc('TORONTO, Ontario, Canada'), 'Toronto, Canada');
  assert.equal(loc('London, England, United Kingdom'), 'London, United Kingdom');
  assert.equal(loc('Bangalore, India'), 'Bengaluru, India');
  assert.equal(loc('IN - Bengaluru, India'), 'Bengaluru, India');
  assert.equal(loc('Gurugram, HR, India'), 'Gurugram, India');
  assert.equal(loc('Singapore, Singapore'), 'Singapore');
  assert.equal(loc('SG - Singapore'), 'Singapore');
});

test('remote forms and work mode', () => {
  for (const v of ['Remote US', 'US Remote', 'USA - Remote', 'US-Remote', 'Remote - USA - Nationwide', 'Remote (US)']) {
    assert.deepEqual(normalizeLocation(v), { location: 'Remote (US)', workMode: 'remote', metro: '' }, v);
  }
  assert.equal(loc('Remote - California'), 'Remote (US-CA)');
  assert.equal(loc('Remote Canada'), 'Remote (Canada)');
  assert.equal(loc('Worldwide'), 'Remote (Global)');
  assert.equal(loc('Remote'), 'Remote');
  assert.deepEqual(normalizeLocation('New York, NY, United States · Hybrid'), { location: 'New York, NY', workMode: 'hybrid', metro: 'New York, NY' });
  assert.deepEqual(normalizeLocation('Hybrid (Chicago)'), { location: 'Chicago, IL', workMode: 'hybrid', metro: 'Chicago, IL' });
});

test('lists, placeholders and junk', () => {
  assert.equal(loc('Mountain View, California; San Francisco, California'), 'Mountain View, CA; San Francisco, CA');
  assert.equal(loc('2 Locations'), 'Multiple Locations');
  assert.equal(loc('Multiple Locations'), 'Multiple Locations');
  assert.equal(loc('N/A'), '');
  assert.equal(loc(''), '');
  assert.equal(loc(undefined), '');
  assert.equal(loc('Seattle, Washington United States'), 'Seattle, WA');
});

test('metro: suburbs map to the CBSA-style principal city', () => {
  for (const v of ['Evanston, IL', 'Glenview, IL', 'Rosemont, IL', 'Oak Brook, IL', 'Schaumburg, IL', 'Naperville, IL']) {
    assert.equal(metroOfLocation(loc(v)), 'Chicago, IL', v);
    assert.equal(normalizeLocation(v).metro, 'Chicago, IL');
  }
  assert.equal(metroOfLocation('Jersey City, NJ'), 'New York, NY');
  assert.equal(metroOfLocation('Bengaluru, India'), '');
  assert.equal(metroOfLocation('Remote (US)'), '');
  assert.equal(metroOfLocation('Chicago, IL; Evanston, IL'), 'Chicago, IL');
});

test('canonicalOfferLocation: provider workplaceType wins for the mode', () => {
  const r = canonicalOfferLocation({ location: 'Chicago, Illinois, United States', workplaceType: 'Hybrid', title: 'Analyst' });
  assert.deepEqual(r, { location: 'Chicago, IL', workMode: 'hybrid', metro: 'Chicago, IL' });
});

test('idempotent on a corpus of real provider strings', () => {
  const corpus = JSON.parse(readFileSync(new URL('./fixtures/location-variants.json', import.meta.url), 'utf8'));
  assert.ok(corpus.length > 1000);
  for (const v of corpus) {
    const once = normalizeLocation(v);
    assert.equal(normalizeLocation(once.location).location, once.location, v);
  }
});

test('bare or site-coded places seen unstandardized in scan history resolve', () => {
  const cases = {
    'Tulsa': 'Tulsa, OK',
    'Canary Wharf': 'London, United Kingdom',
    'LNDN 25 Walbrook FL5, United Kingdom': 'London, United Kingdom',
    'JAX 347, FL': 'Jacksonville, FL',
    'Knutsford': 'Knutsford, United Kingdom',
    'Neuilly-sur-Seine': 'Neuilly-sur-Seine, France',
    'Assago Via del Mulino 11a': 'Assago, Italy',
    'Whippany': 'Whippany, NJ',
    'Kronberg Campus Kronberg 1': 'Kronberg, Germany',
  };
  for (const [raw, want] of Object.entries(cases)) {
    assert.equal(loc(raw), want, raw);
    assert.equal(loc(want), want, `idempotent: ${want}`);
  }
});
