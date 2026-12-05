'use strict';

// Directional operator travel-time references, in minutes. These are screening times, without
// transfers to airports, reservations, a dated return service, or fares.
const viaOttawa = 'https://www.viarail.ca/fr/decouvrez-nos-destinations/trains/quebec-et-ontario/montreal-ottawa';
const viaMontreal = 'https://www.viarail.ca/en/explore-our-destinations/trains/ontario-and-quebec/ottawa-montreal';
const viaQuebec = 'https://www.viarail.ca/en/why-via/train-plane-car-carbon-footprint';
const tpe = 'https://www.tpexpress.co.uk/explore-the-north-and-scotland/destinations/liverpool';
const bus = 'https://www.buseireann.ie/routes-and-timetables/51';
const ground = [
  ['MAN','LPL',35,'rail','https://www.tpexpress.co.uk/travelling-with-us/routes/city/trains-from-manchester-city-to-liverpool-city'],
  ['LPL','MAN',40,'rail',tpe],
  ['CPH','AAR',168,'rail','https://www.dsb.dk/en/train-routes-in-denmark/copenhagen-aarhus'],
  ['AAR','CPH',160,'rail','https://www.dsb.dk/en/train-routes-in-denmark/aarhus-copenhagen'],
  ['NCE','MRS',161,'rail','https://www.sncf-connect.com/en-en/train/route/nice/marseille'],
  ['MRS','NCE',162,'rail','https://www.sncf-connect.com/en-en/train/route/marseille/nice'],
  ['YUL','YOW',124,'rail',viaOttawa], ['YOW','YUL',120,'rail',viaMontreal],
  ['YUL','YQB',197,'rail',viaQuebec], ['YQB','YUL',197,'rail',viaQuebec],
  ['SNN','GWY',110,'coach',bus], ['GWY','SNN',120,'coach',bus],
].map(([from, to, minutes, mode, source]) => ({ from, to, minutes, mode, source,
  timeBasis: ['YQB', 'SNN', 'GWY'].some(c => from === c || to === c) ? 'indicative-corridor-reference' : 'operator-reference',
  reviewedOn: '2026-12-04' }));

const nice = 'https://www.explorenicecotedazur.com/en/explore/towns-villages/coastal-area/nice/';
const oslo = 'https://www.visitnorway.com/listings/bygdoy/15577/';
const evidence = [
  ['nice-fr','history','Old Nice retains its historic street pattern and buildings.',nice],
  ['nice-fr','architecture','Nice has Baroque palaces and Art Deco façades.',nice],
  ['nice-fr','beaches','The city has beaches along the Baie des Anges.',nice],
  ['nice-fr','shopping','Cours Saleya is a named market precinct.',nice],
  ['nice-fr','food','Local food traditions include socca.', 'https://www.explorenicecotedazur.com/culture-et-art-de-vivre-4-jours/'],
  ['oslo-no','adventure','Visit Norway documents canoeing in Nordmarka.', 'https://www.visitnorway.com/places-to-go/eastern-norway/oslo/plan-your-trip/',[6,7,8]],
  ['oslo-no','nature','Bygdøy has forest trails.',oslo],
  ['oslo-no','culture','Bygdøy includes the Fram and Norwegian Maritime museums.',oslo],
  ['oslo-no','family','The Natural History Museum has exhibitions for families.','https://www.visitnorway.com/listings/natural-history-museum/15564/'],
  ['manchester-gb','culture','The city has the Science and Industry Museum and Manchester Art Gallery.', 'https://www.visitmanchester.com/whats-on/exhibitions/'],
  ['manchester-gb','museums','The Science and Industry Museum interprets the city’s industrial heritage.', 'https://www.scienceandindustrymuseum.org.uk/'],
  ['copenhagen-dk','food','Torvehallerne contains food halls and market stalls.', 'https://www.visitcopenhagen.com/copenhagen/planning/torvehallerne-gdk545401'],
  ['copenhagen-dk','history','Amalienborg and Rosenborg appear in the national tourism board’s guide.', 'https://api.www.visitdenmark.com/files/visitdenmark.com/2026-09/-new-visitdenmark-product-manual-4.pdf'],
  ['liverpool-gb','culture','National Museums Liverpool includes the Museum of Liverpool.', 'https://www.liverpoolmuseums.org.uk/museum-of-liverpool'],
  ['marseille-fr','culture','The Mucem focuses on Mediterranean civilizations.', 'https://www.mucem.org/en'],
  ['aarhus-dk','history','Den Gamle By is an open-air museum of Danish urban history.', 'https://www.dengamleby.dk/en/'],
].map(([cityId, theme, fact, sourceUrl, months]) => ({ cityId, theme, fact, sourceUrl, months, confidence: 'primary-published', reviewedOn: '2026-12-04' }));

module.exports = { ground, evidence };
