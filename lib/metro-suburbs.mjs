/**
 * metro-suburbs.mjs — suburb to metro lookup for the pay-band and tracker
 * readers. Upstream's lib/location-normalize.mjs names a metro only for its
 * Census principal cities; a pay band is posted per suburb ("Riverwoods, IL"),
 * so the home band needs the suburbs too.
 */

import { normalizeLocation } from './location-normalize.mjs';

const fold = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[.']/g, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();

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
 * Metro area of a location: "Riverwoods, IL" -> "Chicago, IL". Several places
 * ("; "-joined) give the distinct metros joined with "; ". Falls back to the
 * metro upstream's normalizeLocation names. '' when no place has one.
 */
export function metroOfLocation(location) {
  if (typeof location !== 'string' || !location) return '';
  const norm = normalizeLocation(location);
  const metros = [];
  for (const place of norm.location.split('; ')) {
    const m = place.match(/^(.+), ([A-Z]{2})$/);
    const metro = m ? metroTable().get(`${fold(m[1])}|${m[2]}`) : undefined;
    if (metro && !metros.includes(metro)) metros.push(metro);
  }
  return metros.join('; ') || norm.metro;
}
