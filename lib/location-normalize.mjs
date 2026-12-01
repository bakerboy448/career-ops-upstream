/**
 * location-normalize.mjs — one canonical form for a job's location string.
 *
 * Providers return the same place many ways ("Chicago, IL", "Chicago, Illinois,
 * United States", "CHICAGO", "US - Chicago (60601)", "New York, NY, United
 * States · Hybrid"). Stored as given, they split counts, filters and dedup keys.
 *
 * Canonical form, per place:
 *   - US:            "City, ST"                  ("Chicago, IL")
 *   - elsewhere:     "City, Country"             ("Bengaluru, India"); city-states are just the name ("Singapore")
 *   - no city:       "Remote (US)", "Remote (UK)", "Remote (US-CA)", "Remote (Global)", "Remote (Canada)",
 *                    or a bare country / "StateName, United States" when only that is known
 *   - placeholders:  "Multiple Locations" for "3 Locations" and similar; '' for "N/A"
 * Several places join with "; ". Work mode (remote / hybrid / onsite) is returned
 * separately and never kept inside the location text, except as the "Remote (...)" form.
 *
 * Pure, deterministic, idempotent: normalizeLocation(normalizeLocation(x).location).location
 * equals normalizeLocation(x).location. Unknown places keep their cleaned city
 * name rather than being guessed.
 */

import { deriveWorkMode } from './offer-fields.mjs';

export const US_STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado',
  CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia',
  HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky',
  LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire',
  NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota',
  OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina',
  SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia',
  WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico',
};

const CA_PROVINCES = {
  AB: 'Alberta', BC: 'British Columbia', MB: 'Manitoba', NB: 'New Brunswick',
  NL: 'Newfoundland and Labrador', NS: 'Nova Scotia', NT: 'Northwest Territories', NU: 'Nunavut',
  ON: 'Ontario', PE: 'Prince Edward Island', QC: 'Quebec', SK: 'Saskatchewan', YT: 'Yukon',
};

// Canonical country -> aliases. 2-letter aliases that are also US state codes
// (CA, IN, DE, IL, ...) are left out on purpose: those read as the state.
const COUNTRY_SPEC = `
United States:us,usa,u s,u s a,united states of america,america
Canada:can,canada
United Kingdom:uk,gb,gbr,great britain,england,eng,scotland,wales,northern ireland
India:ind,india
Ireland:ie,irl,republic of ireland
Mexico:mx,mex,mexico
Singapore:sg,sgp
Philippines:ph,phl,philippines,the philippines
Poland:pl,pol
Japan:jp,jpn
China:cn,chn,prc,peoples republic of china
Germany:ger,deu,germany,deutschland
Australia:au,aus
Brazil:br,bra,brasil
Malaysia:my,mys
Argentina:arg
Colombia:col
France:fr,fra
Netherlands:nl,nld,the netherlands
Hong Kong:hk,hkg,hong kong sar,hong kong
Taiwan:tw,twn
Hungary:hu,hun
Portugal:pt,prt
Luxembourg:lu,lux
Italy:it,ita,italia
Spain:es,esp
Sweden:se,swe
Switzerland:ch,che
Romania:ro,rou
Egypt:eg,egy
Thailand:th,tha
Vietnam:vn,vnm,viet nam
Indonesia:indonesia,idn
Chile:chile,chl
Israel:israel,isr
Belgium:be,bel
Denmark:dk,dnk
Turkey:tr,tur,turkiye
South Africa:za,zaf
Costa Rica:cr,cri
United Arab Emirates:ae,uae,are
South Korea:kr,kor,korea,republic of korea
New Zealand:nz,nzl
Czech Republic:cz,cze,czechia
Greece:gr,grc
Peru:pe,per,peru
Saudi Arabia:ksa,sau
Serbia:rs,srb
Bulgaria:bg,bgr
Finland:fi,fin
Norway:no,nor
Austria:at,aut
Lithuania:lt,ltu
Estonia:ee,est
Ukraine:ua,ukr
Pakistan:pk,pak
Bangladesh:bd,bgd
Sri Lanka:lk,lka
Kenya:ke,ken
Nigeria:ng,nga
Morocco:ma,mar
Qatar:qa,qat
Cyprus:cy,cyp
Malta:mt,mlt
Slovakia:sk,svk,slovak republic
Uruguay:uy,ury
Panama:pa,pan
Dominican Republic:do,dom
Guatemala:gt,gtm
El Salvador:sv,slv
Ecuador:ec,ecu
Kazakhstan:kz,kaz
Tunisia:tun
Croatia:hrv
Slovenia:si,svn
Latvia:lv,lva
Jordan:jo,jor
Kuwait:kw,kwt
Bahrain:bh,bhr
Oman:om,omn
Nepal:np,npl
Cambodia:kh,khm
Puerto Rico:pr,pri
North America:north america
EMEA:emea
APAC:apac
LATAM:latam
Europe:europe
Asia:asia
Global:global,worldwide,anywhere,international
`;

// US cities: "City:ST[:alias,alias]". Only names that read as one place on their own.
const US_CITY_SPEC = `
New York:NY:new york city,nyc,manhattan,new york new york
Chicago:IL:chi,chicagoland,the loop,chicago il
Jersey City:NJ
Plano:TX
Whippany:NJ
Tulsa:OK
Pittsburgh:PA
Charlotte:NC
San Francisco:CA:sf,san fransisco,bay area,san francisco bay area
McLean:VA:mclean
Houston:TX
Boston:MA
Los Angeles:CA:la
Tempe:AZ
Seattle:WA
Tampa:FL
Atlanta:GA
Dallas:TX
Philadelphia:PA
Miami:FL
Denver:CO
Baltimore:MD
Washington:DC:washington dc,washington d c
Minneapolis:MN
Austin:TX
Memphis:TN
Phoenix:AZ
Nashville:TN
Orlando:FL
Irving:TX
San Diego:CA
Milwaukee:WI
Alpharetta:GA
Palo Alto:CA
Irvine:CA
San Jose:CA
Sarasota:FL
Cincinnati:OH
Jacksonville:FL:jax
Las Vegas:NV
Boca Raton:FL
Raleigh:NC
Des Moines:IA
Scottsdale:AZ
Salt Lake City:UT
Fort Worth:TX
Indianapolis:IN
Menlo Park:CA
Kansas City:MO
San Antonio:TX
Sacramento:CA
Albuquerque:NM
Omaha:NE
Saint Paul:MN:st paul
Detroit:MI
Durham:NC
Colorado Springs:CO
Saint Louis:MO:st louis
Fort Lauderdale:FL
Tucson:AZ
New Orleans:LA
Oklahoma City:OK
Mountain View:CA
Santa Clara:CA
Sunnyvale:CA
Redwood City:CA
Oakland:CA
Cambridge:MA
Stamford:CT
Hartford:CT
Wilmington:DE
Columbus:OH
Cleveland:OH
Louisville:KY
Portland:OR
Charleston:SC
Richmond:VA
Honolulu:HI
Anchorage:AK
Boise:ID
`;

// Non-US cities: "City:Country[:alias,alias]".
const INTL_CITY_SPEC = `
Bengaluru:India:bangalore,bengalooru,bengaluru karnataka
Gurugram:India:gurgaon
Hyderabad:India
Pune:India
Mumbai:India:bombay
Navi Mumbai:India
Chennai:India
Kolkata:India:calcutta
Jaipur:India
Noida:India
Delhi:India:new delhi
Ahmedabad:India
Coimbatore:India
Bhubaneswar:India
Kochi:India
Nagpur:India
Indore:India
Thane:India
Vadodara:India
Toronto:Canada
Montreal:Canada
Vancouver:Canada
Calgary:Canada
Ottawa:Canada
Edmonton:Canada
Mississauga:Canada
Halifax:Canada
Winnipeg:Canada
Quebec City:Canada:quebec
Laval:Canada
Waterloo:Canada
London:United Kingdom:canary wharf,lndn
Manchester:United Kingdom
Knutsford:United Kingdom
Glasgow:United Kingdom
Edinburgh:United Kingdom
Belfast:United Kingdom
Bournemouth:United Kingdom
Cardiff:United Kingdom
Leeds:United Kingdom
Bristol:United Kingdom
Dublin:Ireland
Limerick:Ireland
Cork:Ireland
Singapore:Singapore
Hong Kong:Hong Kong
Tokyo:Japan
Osaka:Japan
Seoul:South Korea
Shanghai:China
Beijing:China
Hangzhou:China
Shenzhen:China
Taipei:Taiwan
Kuala Lumpur:Malaysia
Bangkok:Thailand
Jakarta:Indonesia
Manila:Philippines:~metro manila
Makati:Philippines
Taguig:Philippines:taguig city,city of taguig
Quezon City:Philippines:quezon
Pasig:Philippines
Mandaluyong:Philippines
Cebu City:Philippines:cebu
Ho Chi Minh City:Vietnam
Hanoi:Vietnam
Sydney:Australia
Melbourne:Australia
Brisbane:Australia
Canberra:Australia
Auckland:New Zealand
Wellington:New Zealand
Mexico City:Mexico:ciudad de mexico,cdmx
Monterrey:Mexico
Guadalajara:Mexico
Buenos Aires:Argentina:ciudad autonoma de buenos aires
Sao Paulo:Brazil
Rio de Janeiro:Brazil
Bogota:Colombia
Medellin:Colombia
Lima:Peru
Santiago:Chile
San Salvador:El Salvador
Santo Domingo:Dominican Republic
Warsaw:Poland:warszawa
Krakow:Poland
Wroclaw:Poland
Gdansk:Poland
Katowice:Poland
Prague:Czech Republic
Budapest:Hungary
Bucharest:Romania
Cluj Napoca:Romania:cluj-napoca
Sofia:Bulgaria
Bratislava:Slovakia
Belgrade:Serbia
Athens:Greece
Berlin:Germany
Munich:Germany
Frankfurt:Germany:frankfurt am main
Paris:France
Kronberg:Germany
Neuilly-sur-Seine:France
Amsterdam:Netherlands
Brussels:Belgium:bruxelles
Luxembourg:Luxembourg:luxembourg city
Zurich:Switzerland
Geneva:Switzerland:geneve
Vienna:Austria
Milan:Italy:milano
Assago:Italy
Rome:Italy:roma
Turin:Italy:torino
Madrid:Spain
Barcelona:Spain
Lisbon:Portugal
Stockholm:Sweden
Copenhagen:Denmark
Helsinki:Finland
Oslo:Norway
Cairo:Egypt
Johannesburg:South Africa
Nairobi:Kenya
Lagos:Nigeria
Dubai:United Arab Emirates
Abu Dhabi:United Arab Emirates
Riyadh:Saudi Arabia
Tel Aviv:Israel
Istanbul:Turkey
Karachi:Pakistan
Almaty:Kazakhstan
`;

// US metros, CBSA-style principal-city names: "Metro, ST|ST|suburb,suburb ST,...".
// A suburb inherits the metro's state unless it carries its own two-letter state.
const METRO_SPEC = `
Chicago, IL|IL|Chicago,Evanston,Glenview,Rosemont,Oak Brook,Oakbrook Terrace,Schaumburg,Naperville,Aurora,Elgin,Joliet,Arlington Heights,Lombard,Downers Grove,Itasca,Northbrook,Deerfield,Lake Forest,Riverwoods,Bannockburn,Vernon Hills,Elk Grove Village,Des Plaines,Skokie,Oak Park,Berwyn,Wheaton,Lisle,Warrenville,Hoffman Estates,Palatine,Rolling Meadows,Bolingbrook,Orland Park,Tinley Park,Lincolnshire,Buffalo Grove,Libertyville,Gurnee,Waukegan,Highland Park,Wilmette,Northfield,Hinsdale,Westmont,Burr Ridge,Park Ridge,Lake Zurich,Woodridge,Oak Lawn,Mount Prospect,Wheeling,Bloomingdale,Addison,Glendale Heights,St Charles,Geneva,Batavia,Crystal Lake,McHenry,Hammond IN,Merrillville IN,Gary IN,Kenosha WI
New York, NY|NY|New York,Brooklyn,Queens,Bronx,Staten Island,Long Island City,White Plains,Purchase,Yonkers,Rye,Tarrytown,Hicksville,Melville,Garden City,Uniondale,Jersey City NJ,Newark NJ,Hoboken NJ,Edison NJ,Iselin NJ,Parsippany NJ,Morristown NJ,Princeton NJ,Paramus NJ,Newark,Weehawken NJ,Secaucus NJ,Livingston NJ,East Brunswick NJ,North Brunswick NJ,New Brunswick NJ,Piscataway NJ,Basking Ridge NJ,Bridgewater NJ,Stamford CT,Greenwich CT,Norwalk CT,Bridgeport CT
San Francisco, CA|CA|San Francisco,Oakland,Berkeley,San Mateo,South San Francisco,Redwood City,Foster City,Emeryville,Walnut Creek,Pleasanton,San Ramon,Menlo Park,Burlingame
San Jose, CA|CA|San Jose,Palo Alto,Mountain View,Sunnyvale,Santa Clara,Cupertino,Milpitas,Campbell,Los Gatos,Fremont
Los Angeles, CA|CA|Los Angeles,Santa Monica,Culver City,El Segundo,Beverly Hills,Pasadena,Burbank,Glendale,Long Beach,Irvine,Santa Ana,Anaheim,Tustin,Newport Beach,Costa Mesa,Torrance,Woodland Hills,Calabasas,Playa Vista,Rosemead
Boston, MA|MA|Boston,Cambridge,Quincy,Burlington,Waltham,Woburn,Marlborough,Westborough,Lexington,Needham,Braintree,Somerville,Newton,Wellesley,Andover,Bedford,Framingham,Lowell
Dallas, TX|TX|Dallas,Plano,Irving,Frisco,Addison,Richardson,Fort Worth,Arlington,Carrollton,Coppell,Las Colinas,Southlake,Westlake,Lewisville,Mckinney,Allen,Grapevine
Houston, TX|TX|Houston,The Woodlands,Woodlands,Sugar Land,Katy,Pearland,Spring,Cypress
Austin, TX|TX|Austin,Round Rock,Cedar Park,Georgetown
Atlanta, GA|GA|Atlanta,Alpharetta,Marietta,Kennesaw,Sandy Springs,Duluth,Norcross,Roswell,Smyrna,Johns Creek,Peachtree Corners,Decatur
Washington, DC|DC|Washington,Arlington VA,McLean VA,Reston VA,Alexandria VA,Tysons VA,Herndon VA,Ashburn VA,Fairfax VA,Vienna VA,Falls Church VA,Bethesda MD,Rockville MD,Silver Spring MD,Chevy Chase MD,Gaithersburg MD,Greenbelt MD
Philadelphia, PA|PA|Philadelphia,Conshohocken,King of Prussia,Berwyn,Malvern,Radnor,Wayne,Blue Bell,Horsham,Crum Lynne,Wilmington DE,Newark DE,Camden NJ,Cherry Hill NJ,Mount Laurel NJ
Charlotte, NC|NC|Charlotte,Concord,Huntersville,Fort Mill SC,Rock Hill SC,Gastonia
Phoenix, AZ|AZ|Phoenix,Tempe,Scottsdale,Chandler,Mesa,Gilbert,Glendale,Peoria,Goodyear
Seattle, WA|WA|Seattle,Bellevue,Redmond,Kirkland,Tacoma,Renton,Everett
Minneapolis, MN|MN|Minneapolis,Saint Paul,Bloomington,Eden Prairie,Plymouth,Minnetonka
Miami, FL|FL|Miami,Fort Lauderdale,Boca Raton,West Palm Beach,Sunrise,Coral Gables,Plantation,Weston,Doral,Hollywood,Pompano Beach,Palm Beach
Tampa, FL|FL|Tampa,Saint Petersburg,St Petersburg,Clearwater,Brandon
Orlando, FL|FL|Orlando,Lake Mary,Winter Park,Maitland,Heathrow
Jacksonville, FL|FL|Jacksonville
Denver, CO|CO|Denver,Aurora,Lakewood,Englewood,Littleton,Westminster,Greenwood Village,Centennial,Broomfield
Pittsburgh, PA|PA|Pittsburgh
Columbus, OH|OH|Columbus,Dublin,Westerville,New Albany
Cleveland, OH|OH|Cleveland,Highland Hills,Independence,Beachwood
Cincinnati, OH|OH|Cincinnati
Detroit, MI|MI|Detroit,Troy,Southfield,Auburn Hills,Dearborn,Farmington Hills
Kansas City, MO|MO|Kansas City,Overland Park KS,Lenexa KS
Saint Louis, MO|MO|Saint Louis,St Louis,Clayton,Chesterfield,O'Fallon
Milwaukee, WI|WI|Milwaukee,Brookfield,Wauwatosa
Nashville, TN|TN|Nashville,Franklin,Brentwood
Indianapolis, IN|IN|Indianapolis,Carmel
Baltimore, MD|MD|Baltimore,Columbia,Towson
Hartford, CT|CT|Hartford
Richmond, VA|VA|Richmond,Glen Allen
Buffalo, NY|NY|Buffalo,Getzville,Amherst
Salt Lake City, UT|UT|Salt Lake City,Draper,Lehi,Sandy
San Diego, CA|CA|San Diego
Sacramento, CA|CA|Sacramento
Raleigh, NC|NC|Raleigh,Durham,Cary,Morrisville
San Antonio, TX|TX|San Antonio
Las Vegas, NV|NV|Las Vegas,Henderson
Portland, OR|OR|Portland,Beaverton,Hillsboro
New Orleans, LA|LA|New Orleans
`;
let metroByPlace = null;
function metroTable() {
  if (metroByPlace) return metroByPlace;
  metroByPlace = new Map();
  for (const line of METRO_SPEC.trim().split('\n')) {
    const [metro, metroSt, list] = line.split('|');
    for (const entry of list.split(',')) {
      const m = entry.match(/^(.+?)(?: ([A-Z]{2}))?$/);
      const key = `${fold(m[1])}|${m[2] || metroSt}`;
      if (!metroByPlace.has(key)) metroByPlace.set(key, metro);
    }
  }
  return metroByPlace;
}

/**
 * Metro area of a canonical location: "Evanston, IL" -> "Chicago, IL". A list
 * of places gives the distinct metros joined with "; ". '' when no place has
 * a known metro (non-US places, remote, unlisted towns).
 *
 * @param {string} location canonical location from normalizeLocation
 * @returns {string}
 */
export function metroOfLocation(location) {
  if (typeof location !== 'string' || !location) return '';
  const metros = [];
  for (const place of location.split('; ')) {
    const m = place.match(/^(.+), ([A-Z]{2})$/);
    const metro = m ? metroTable().get(`${fold(m[1])}|${m[2]}`) : undefined;
    if (metro && !metros.includes(metro)) metros.push(metro);
  }
  return metros.join('; ');
}

const CITY_STATES = new Set(['Singapore', 'Hong Kong', 'Luxembourg']);

const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[.']/g, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();

const COUNTRY_ALIAS = new Map();
for (const line of COUNTRY_SPEC.trim().split('\n')) {
  const [name, aliases] = line.split(':');
  COUNTRY_ALIAS.set(fold(name), name);
  for (const a of aliases.split(',')) COUNTRY_ALIAS.set(fold(a), name);
}

for (const key of [...COUNTRY_ALIAS.keys()]) {
  const up = key.toUpperCase();
  if (key.length === 2 && (US_STATES[up] || CA_PROVINCES[up])) COUNTRY_ALIAS.delete(key);
}

const STATE_BY_NAME = new Map(Object.entries(US_STATES).map(([ab, name]) => [fold(name), ab]));
STATE_BY_NAME.set('washington dc', 'DC'); STATE_BY_NAME.set('washington d c', 'DC'); STATE_BY_NAME.set('dc', 'DC');
const PROV_BY_NAME = new Map(Object.entries(CA_PROVINCES).map(([ab, name]) => [fold(name), ab]));
PROV_BY_NAME.set('quebec', 'QC');

// folded alias or name -> {city, st} / {city, country}
const US_CITIES = new Map();
for (const line of US_CITY_SPEC.trim().split('\n')) {
  const [city, st, aliases = ''] = line.split(':');
  for (const key of [city, ...aliases.split(',').filter(Boolean)]) US_CITIES.set(fold(key), { city, st });
}
const INTL_CITIES = new Map();
for (const line of INTL_CITY_SPEC.trim().split('\n')) {
  const [city, country, aliases = ''] = line.split(':');
  for (const key of [city, ...aliases.split(',').filter(Boolean)]) {
    INTL_CITIES.set(fold(key.replace(/^~/, '')), { city, country, region: key.startsWith('~') });
  }
}
const CITY_MAX_WORDS = 4;

const MODE_REMOTE = /\b(?:remote|telecommute|teletravail|work from home|home[- ]?based)\b/gi;
const MODE_HYBRID = /\bhybrid\b/gi;
const MODE_ONSITE = /\bon[- ]?site\b|\bin[- ]office\b/gi;
const NOISE_WORDS = /\b(?:nationwide|within|anywhere in|anywhere|all locations|east coast|west coast|northeast|northwest|southeast|southwest|midwest)\b/gi;
const TRAILING_JUNK = /\s+(?:metro(?:politan)? area|offices?|hq|headquarters|campus|branch|corp(?:orate)?)\s*$/i;
const PLACEHOLDER = /^(?:n\/?a|none|null|tbd|tba|unknown|not specified|not applicable|-+|zz|location|locations|other|various|\?+)$/i;
const MULTIPLE = /^(?:\d+\+?\s+locations?|multiple locations?|multi[- ]location|all locations.*|various locations?)$/i;
const REMOTE_REGION = /^Remote \((.*)\)$/;
const REMOTE_NAMES = new Set(['US', 'UK', 'Global', ...[...new Set(COUNTRY_ALIAS.values())]]);

const hasMode = (re, s) => { re.lastIndex = 0; return re.test(s); };

const isRemoteRegionList = (inner) => inner.split(/\s*,\s*/).every((p) => REMOTE_NAMES.has(p) || /^US-[A-Z]{2}$/.test(p));

const titleCaseIfShouty = (s) => {
  if (!/[A-Za-z]/.test(s)) return s;
  const letters = s.replace(/[^A-Za-z]/g, '');
  if (letters.length < 4 || (letters !== letters.toUpperCase() && letters !== letters.toLowerCase())) return s;
  return s.toLowerCase().replace(/(^|[\s-])([a-z])/g, (m, a, b) => a + b.toUpperCase())
    .replace(/\b(Of|De|Sur|La|Le|Du|Des|Am|Von)\b(?!$)/g, (w) => w.toLowerCase());
};

function stripZips(s) {
  return s.replace(/\b\d{5}(?:-\d{4})?\b/g, ' ').replace(/\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b/g, ' ');
}

// Parentheses: keep a short region/country hint, drop everything else (building names, site codes, "(HQ)").
function openParens(s) {
  return s.replace(/\(([^)]*)\)/g, (m, inner) => {
    const f = fold(inner);
    const words = inner.trim().split(/\s+/);
    const city = lookupCityPrefix(words);
    if (COUNTRY_ALIAS.has(f) || PROV_BY_NAME.has(f) || STATE_BY_NAME.has(f) || /^[A-Z]{2}$/.test(inner.trim())
      || (city && city.n === words.length) || /^(?:remote|hybrid|on[- ]?site)$/i.test(inner.trim())) return `, ${inner}, `;
    return ' ';
  }).replace(/[()]/g, ' ');
}

function lookupCityPrefix(words) {
  const max = Math.min(CITY_MAX_WORDS, words.length);
  for (let n = max; n >= 1; n--) {
    const key = fold(words.slice(0, n).join(' '));
    const us = US_CITIES.get(key);
    if (us) return { n, hit: { city: us.city, st: us.st } };
    const intl = INTL_CITIES.get(key);
    if (intl) return { n, hit: { city: intl.city, country: intl.country, region: intl.region } };
  }
  return null;
}

/**
 * One comma-free fragment -> list of atoms {t:'country'|'state'|'prov'|'city', ...}.
 * Handles bare cities with trailing building/site junk, "ST City" and "City ST"
 * prefixes/suffixes and Workday-style site codes ("US FL JAX 347").
 */
function atomsOfPart(raw, preferState = false) {
  const whole = fold(raw);
  let part = (US_CITIES.has(whole) || INTL_CITIES.has(whole) ? raw : raw.replace(/^greater\s+/i, '').replace(/\s+(?:metro(?:politan)?\s+)?area\s*$/i, '')).replace(TRAILING_JUNK, '').replace(TRAILING_JUNK, '').replace(TRAILING_JUNK, '').replace(/^[\s-]+|[\s-]+$/g, '').trim();
  if (!part || PLACEHOLDER.test(part)) return [];
  const tight = part.match(/^([A-Z]{2,3})-(?=[A-Za-z])(.+)$/);
  if (tight && (US_STATES[tight[1]] || CA_PROVINCES[tight[1]] || COUNTRY_ALIAS.has(fold(tight[1])))) {
    return [...atomsOfPart(tight[1]), ...atomsOfPart(tight[2], preferState)];
  }
  const trailingCountry = part.match(/^(.+?)\s+(United States(?: of America)?|USA|Canada|United Kingdom|India|Ireland|Australia)$/i);
  if (trailingCountry && !COUNTRY_ALIAS.has(fold(part))) {
    return [...atomsOfPart(trailingCountry[1], preferState), { t: 'country', name: COUNTRY_ALIAS.get(fold(trailingCountry[2])) }];
  }
  const f = fold(part);
  if (preferState && STATE_BY_NAME.has(f)) return [{ t: 'state', st: STATE_BY_NAME.get(f), named: true }];
  if (COUNTRY_ALIAS.has(f) && !(part.length === 2 && part !== part.toUpperCase())) return [{ t: 'country', name: COUNTRY_ALIAS.get(f) }];
  if (/^[A-Z]{2}$/.test(part) && US_STATES[part]) return [{ t: 'state', st: part }];
  if (/^[A-Z]{2}$/.test(part) && CA_PROVINCES[part]) return [{ t: 'prov', st: part }];
  if (PROV_BY_NAME.has(f)) return [{ t: 'prov', st: PROV_BY_NAME.get(f) }];

  const words = part.split(/\s+/);
  const out = [];

  // Leading country / state codes: "USA NY New York City ...", "US FL JAX 347", "IND PUNE FL7", "WI Milwaukee".
  let i = 0;
  while (i < words.length - 1 && i < 2) {
    const w = words[i];
    const fw = fold(w);
    if (COUNTRY_ALIAS.has(fw) && /^[A-Za-z]{2,3}$/.test(w) && w === w.toUpperCase() && words.length > i + 1) {
      out.push({ t: 'country', name: COUNTRY_ALIAS.get(fw) }); i++; continue;
    }
    if (/^[A-Z]{2}$/.test(w) && US_STATES[w] && out.length === 0 && words.length > 1 && (i === 0)) {
      const rest = words.slice(1);
      if (lookupCityPrefix(rest) || /^[A-Z][a-z]/.test(rest[0]) || out.length) { out.push({ t: 'state', st: w }); i++; continue; }
    }
    if (/^[A-Z]{2}$/.test(w) && US_STATES[w] && out.some((a) => a.t === 'country')) { out.push({ t: 'state', st: w }); i++; continue; }
    break;
  }
  const rest = words.slice(i);
  if (!rest.length) return out;

  if (rest.length > 1 && /^[A-Z]{2}$/.test(rest[0]) && !US_STATES[rest[0]] && lookupCityPrefix(rest.slice(1))) rest.shift();
  let hit = lookupCityPrefix(rest);
  if (!hit) {
    for (let k = 1; k < Math.min(4, rest.length); k++) {
      const tailHit = lookupCityPrefix(rest.slice(k));
      if (tailHit && tailHit.n === rest.length - k) { hit = { n: rest.length, hit: tailHit.hit }; break; }
    }
  }
  if (hit) {
    const atom = { t: 'city', name: hit.hit.city, st: hit.hit.st, country: hit.hit.country, known: true, region: hit.hit.region, raw: rest.join(' ') };
    out.push(atom);
    const tail = rest.slice(hit.n);
    if (tail.length && /^[A-Z]{2}$/.test(tail[0]) && US_STATES[tail[0]]) out.push({ t: 'state', st: tail[0] });
    else if (tail.length && STATE_BY_NAME.has(fold(tail.join(' ')))) out.push({ t: 'state', st: STATE_BY_NAME.get(fold(tail.join(' '))) });
    return out;
  }

  // "Kansas City MO", "Burlington Massachusetts", "Merrillville IN".
  const m = rest.join(' ').match(/^(.+?)\s+([A-Z]{2})(?:\s|$)/);
  if (m && US_STATES[m[2]] && !PLACEHOLDER.test(m[1]) && m[1].split(/\s+/).length <= 3 && /^[A-Z]/.test(m[1])) {
    out.push({ t: 'city', name: titleCaseIfShouty(m[1]) }, { t: 'state', st: m[2] });
    return out;
  }
  for (let n = Math.min(2, rest.length - 1); n >= 1; n--) {
    const stName = fold(rest.slice(-n).join(' '));
    if (rest.length > n && STATE_BY_NAME.has(stName) && rest.length - n <= 3) {
      out.push({ t: 'city', name: titleCaseIfShouty(rest.slice(0, -n).join(' ')) }, { t: 'state', st: STATE_BY_NAME.get(stName) });
      return out;
    }
  }

  const f2 = fold(rest.join(' '));
  if (STATE_BY_NAME.has(f2)) { out.push({ t: 'state', st: STATE_BY_NAME.get(f2), named: true }); return out; }
  if (COUNTRY_ALIAS.has(f2)) { out.push({ t: 'country', name: COUNTRY_ALIAS.get(f2) }); return out; }
  out.push({ t: 'city', name: titleCaseIfShouty(rest.join(' ')) });
  return out;
}

/** Split one place-list segment into groups {city?, st?, prov?, country?} */
function groupsOfSegment(segment, preferState = false) {
  const parts = segment.split(/\s+[-–—]\s+|\s*\/\s*|,/).map((p) => p.trim()).filter(Boolean);
  const atoms = parts.flatMap((p) => atomsOfPart(p, preferState));
  const hasForeign = atoms.some((a) => a.t === 'country' && a.name !== 'United States')
    || atoms.some((a) => a.t === 'prov');
  const groups = [];
  let cur = null;
  const flush = () => { if (cur) groups.push(cur); cur = null; };
  for (const a of atoms) {
    if (a.t === 'city') {
      if (a.region && cur && cur.city) continue;
      if (cur && cur.city && !cur.explicit && a.known && a.raw && STATE_BY_NAME.has(fold(a.raw))) {
        cur.st = STATE_BY_NAME.get(fold(a.raw)); cur.explicit = true; continue;
      }
      if (cur && !cur.city && cur.country && !cur.st && !cur.prov) { cur.city = a.name; cur.known = a.known; if (a.country) cur.tableCountry = a.country; continue; }
      if (cur && !cur.city && cur.st && !cur.country && !cur.prov) {
        // "IL - Chicago": a leading state code belongs to the city that follows.
        const keepTable = a.country && a.country !== 'United States';
        cur = { city: a.name, st: keepTable ? undefined : cur.st, country: a.country, known: a.known, explicit: !keepTable };
        continue;
      }
      if (cur && cur.city && cur.explicit) flush();
      else if (cur && cur.city && !a.known) continue;
      else if (cur && cur.city && a.known) flush();
      else if (cur && !cur.city) flush();
      cur = { city: a.name, st: a.st, country: a.country, known: a.known, explicit: false };
    } else if (a.t === 'state') {
      if (hasForeign && !(cur && cur.country === 'United States')) continue;
      if (cur && cur.city && (!cur.st || !cur.explicit)) { cur.st = a.st; cur.explicit = true; }
      else if (cur && (cur.st || cur.city)) continue;
      else { flush(); cur = { st: a.st, namedOnly: a.named, explicit: true }; }
    } else if (a.t === 'prov') {
      if (cur && cur.city && !cur.prov) { cur.prov = a.st; cur.explicit = true; }
      else if (!cur) cur = { prov: a.st, explicit: true };
    } else if (a.t === 'country') {
      if (cur && cur.countryExplicit && cur.country === a.name) continue;
      if (cur && !cur.countryExplicit && (cur.city || cur.st || cur.prov)) { cur.country = a.name; cur.countryExplicit = true; cur.explicit = true; }
      else { flush(); cur = { country: a.name, countryExplicit: true, explicit: true }; }
    }
  }
  flush();
  // "New York, New York": a state name in first position that duplicates a city entry.
  const hasKnown = groups.some((g) => g.known || (g.city && (g.st || g.country)));
  return groups.filter((g) => !(hasKnown && g.city && !g.known && !g.st && !g.country && !g.prov)).map((g) => {
    if (!g.city && g.st) {
      const asCity = US_CITIES.get(fold(US_STATES[g.st]));
      if (asCity && asCity.st === g.st) return { city: asCity.city, st: g.st, country: 'United States', known: true };
    }
    return g;
  });
}

function formatGroup(g) {
  const isUS = g.country === 'United States' || (g.st && !g.country) || (g.country === undefined && g.st);
  if (g.city) {
    const key = fold(g.city);
    const us = US_CITIES.get(key);
    const intl = INTL_CITIES.get(key);
    const city = us ? us.city : intl ? intl.city : g.city;
    if (g.prov) return `${city}, Canada`;
    if (g.st && (g.country === undefined || g.country === 'United States')) return `${city}, ${g.st}`;
    if (g.country && g.country !== 'United States') {
      return CITY_STATES.has(city) || CITY_STATES.has(g.country) || fold(city) === fold(g.country) ? g.country : `${city}, ${g.country}`;
    }
    if (g.country === 'United States') return us ? `${city}, ${us.st}` : `${city}, United States`;
    if (us) return `${city}, ${us.st}`;
    if (intl) return CITY_STATES.has(city) || fold(city) === fold(intl.country) ? intl.country : `${city}, ${intl.country}`;
    return city;
  }
  if (g.st && isUS) return `${US_STATES[g.st]}, United States`;
  if (g.prov) return 'Canada';
  if (g.country) return g.country;
  return '';
}

function remoteRegion(groups, text) {
  if (/\b(?:global|worldwide|anywhere|international)\b/i.test(text) && !groups.some((g) => g.country || g.st)) return 'Global';
  const names = [];
  for (const g of groups) {
    if (g.st && !g.city && (!g.country || g.country === 'United States')) names.push(`US-${g.st}`);
    else if (g.prov && !g.city) names.push('Canada');
    else if (g.country) names.push(g.country === 'United States' ? 'US' : g.country === 'United Kingdom' ? 'UK' : g.country);
    else if (g.city && (g.st)) names.push(`US-${g.st}`);
  }
  const uniq = [...new Set(names)];
  // A US-state restriction is subsumed by an explicit nationwide "US".
  const out = uniq.includes('US') ? uniq.filter((n) => !n.startsWith('US-')) : uniq;
  if (out.includes('Global')) return 'Global';
  return out.join(', ');
}

/**
 * @param {unknown} raw provider / stored location
 * @returns {{location: string, workMode: ''|'remote'|'hybrid'|'onsite', metro: string}}
 */
function normalizeOnce(raw) {
  if (typeof raw !== 'string') return { location: '', workMode: '', metro: '' };
  let text = raw.replace(/\s+/g, ' ').trim();
  if (!text || PLACEHOLDER.test(text)) return { location: '', workMode: '', metro: '' };
  if (MULTIPLE.test(text)) return { location: 'Multiple Locations', workMode: '', metro: '' };

  // Already canonical remote form: "Remote (US)", "Remote (US, Canada)".
  const rm = text.match(REMOTE_REGION);
  if (rm && isRemoteRegionList(rm[1])) {
    return { location: text, workMode: 'remote', metro: '' };
  }

  text = stripZips(text);
  const segments = text.split(/\s*;\s*|\s+·\s+|\s*·\s*|\s+\|\s+|\s+\/\s+|,?\s+(?:or|OR)\s+|\s+and\s+/);

  let hybrid = false; let remote = false; let onsite = false;
  const cityGroups = [];
  const countryGroups = [];
  const remoteGroups = [];
  let global = false;
  const remoteLiterals = [];
  for (let seg of segments) {
    if (!seg || !seg.trim()) continue;
    const lit = seg.trim().match(REMOTE_REGION);
    if (lit && isRemoteRegionList(lit[1])) { remote = true; remoteLiterals.push(seg.trim()); continue; }
    seg = openParens(seg);
    const segHybrid = hasMode(MODE_HYBRID, seg);
    const segRemote = hasMode(MODE_REMOTE, seg);
    const segOnsite = hasMode(MODE_ONSITE, seg);
    hybrid ||= segHybrid; remote ||= segRemote; onsite ||= segOnsite;
    seg = seg.replace(MODE_HYBRID, ' ').replace(MODE_REMOTE, ' ').replace(MODE_ONSITE, ' ').replace(NOISE_WORDS, ' ')
      .replace(/^[\s,-]+|[\s,-]+$/g, '').replace(/\s+-\s*$/, '').trim();
    if (!seg) continue;
    if (/^(?:global|worldwide|international)$/i.test(seg)) { global = true; continue; }
    const groups = groupsOfSegment(seg, segRemote);
    for (const g of groups) {
      if (g.city || (g.st && !g.country) || (g.st && g.country === 'United States' && !g.city && g.namedOnly)) {
        (segRemote && !g.city ? remoteGroups : cityGroups).push(g);
      } else if (segRemote) remoteGroups.push(g);
      else countryGroups.push(g);
    }
  }

  const places = [];
  const seen = new Set();
  const add = (s) => { if (s && !seen.has(s)) { seen.add(s); places.push(s); } };
  for (const g of cityGroups) add(formatGroup(g));
  const cityCountries = new Set(cityGroups.map((g) => {
    if (g.country) return g.country;
    if (g.st || g.prov) return g.prov ? 'Canada' : 'United States';
    const k = fold(g.city || '');
    return US_CITIES.has(k) ? 'United States' : INTL_CITIES.get(k)?.country;
  }));

  if (places.length === 0 && remoteLiterals.length && !remoteGroups.length && !countryGroups.length && !global) {
    return { location: [...new Set(remoteLiterals)].join('; '), workMode: hybrid ? 'hybrid' : 'remote', metro: '' };
  }
  if (places.length === 0 && (remote || global)) {
    const region = global ? 'Global' : remoteRegion([...remoteGroups, ...countryGroups], raw);
    const loc = region ? `Remote (${region})` : 'Remote';
    return { location: loc, workMode: hybrid ? 'hybrid' : 'remote', metro: '' };
  }
  for (const g of countryGroups) {
    if (!cityCountries.has(g.country) && !(g.country === 'Global' && places.length)) add(formatGroup(g));
  }
  for (const g of remoteGroups) {
    if (!cityCountries.has(g.country) || g.st) add(`Remote (${remoteRegion([g], raw)})`);
  }
  for (const lit of remoteLiterals) add(lit);

  const mode = hybrid ? 'hybrid' : remote ? 'remote' : onsite ? 'onsite' : '';
  let location = places.join('; ');
  if (!location && global) location = 'Remote (Global)';
  if (!location) {
    // Nothing parsed: keep a cleaned, de-shouted version so no data is lost.
    location = titleCaseIfShouty(text.replace(/\s+/g, ' ').trim());
    if (PLACEHOLDER.test(location)) location = '';
  }
  return { location, workMode: location.startsWith('Remote (') && !mode ? 'remote' : mode, metro: metroOfLocation(location) };
}

/**
 * Canonical location and work mode of a provider offer, for the scan writers.
 * The mode comes from the offer's own signals first (workplaceType, title,
 * description) via deriveWorkMode, then from words inside the location text.
 *
 * @param {{location?: string, workplaceType?: string, title?: string, description?: string}} offer
 * @returns {{location: string, workMode: ''|'remote'|'hybrid'|'onsite'}}
 */
export function canonicalOfferLocation(offer) {
  const raw = typeof offer?.location === 'string' ? offer.location : '';
  const norm = normalizeLocation(raw);
  const derived = deriveWorkMode(offer || {});
  return { location: norm.location, workMode: derived || norm.workMode, metro: norm.metro };
}

/**
 * Canonical location, work mode and metro of a raw location string.
 * Re-normalizes the result until it is stable, which makes the function idempotent.
 *
 * @param {unknown} raw provider / stored location
 * @returns {{location: string, workMode: ''|'remote'|'hybrid'|'onsite', metro: string}}
 */
export function normalizeLocation(raw) {
  let r = normalizeOnce(raw);
  for (let i = 0; i < 3; i++) {
    const next = normalizeOnce(r.location);
    if (next.location === r.location) break;
    r = { location: next.location, workMode: r.workMode || next.workMode, metro: next.metro };
  }
  return r;
}
