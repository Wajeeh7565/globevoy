'use strict';

const facts = [
  ['winnipeg-ca', 'food', 'The Forks Market has a food hall with multiple local dining options.', 'https://www.tourismwinnipeg.com/things-to-do/attractions/display,listing/06215/the-forks-market'],
  ['winnipeg-ca', 'culture', 'The Forks National Historic Site is in central Winnipeg.', 'https://parks.canada.ca/lhn-nhs/mb/forks/visit.aspx'],
  ['winnipeg-ca', 'history', 'The Forks National Historic Site interprets Winnipeg’s river junction.', 'https://parks.canada.ca/lhn-nhs/mb/forks/visit.aspx'],
  ['vancouver-ca', 'nature', 'Stanley Park contains forest trails and waterfront paths.', 'https://vancouver.ca/Parks-Recreation-Culture/Stanley-Park.aspx'],
  ['vancouver-ca', 'adventure', 'Destination Vancouver documents an 8 km forest walking route in Stanley Park.', 'https://www.destinationvancouver.com/inspirations/outdoors/stanley-park-visitor-guide'],
  ['lisbon-pt', 'history', 'Lisbon’s Belém district includes the UNESCO-listed Belém Tower.', 'https://www.visitlisboa.com/en/p/Heritage'],
  ['lisbon-pt', 'culture', 'Visit Lisboa documents Fado as UNESCO-listed intangible cultural heritage.', 'https://www.visitlisboa.com/en/p/Heritage'],
  ['porto-pt', 'history', 'Porto’s historic centre is listed as UNESCO World Cultural Heritage.', 'https://visitporto.travel/en-GB/districts/historic'],
  ['porto-pt', 'culture', 'The historic Porto and Gaia waterfront districts are identified by Visit Porto.', 'https://visitporto.travel/en-GB/districts/historic'],
  ['porto-pt', 'food', 'Mercado do Bolhão is a public food market in Porto.', 'https://visitporto.travel/index.php/en-GB/attraction/food-wine'],
  ['chicago-us', 'culture', 'The Loop includes the Chicago Cultural Center and public Riverwalk.', 'https://www.choosechicago.com/neighborhoods/loop/'],
  ['chicago-us', 'food', 'Chicago’s downtown Loop has dining alongside its cultural attractions.', 'https://www.choosechicago.com/neighborhoods/loop/'],
  ['madrid-es', 'food', 'Madrid’s visitor guide documents the San Miguel and San Ildefonso markets.', 'https://www.esmadrid.com/sites/default/files/tapas_and_markets_madrid.pdf'],
  ['madrid-es', 'culture', 'The Prado displays works by Velázquez and Goya.', 'https://servicios.museodelprado.es/doclinks/pdf/visita/plano/m/2025/plano_ing.pdf?v=20250314#page=6'],
  ['madrid-es', 'history', 'The Prado’s collection traces the Spanish royal collection and early modern painting.', 'https://servicios.museodelprado.es/doclinks/pdf/visita/plano/m/2025/plano_ing.pdf?v=20250314#page=6'],
  ['barcelona-es', 'history', 'Barcelona’s Gothic Quarter preserves Roman and medieval sites.', 'https://bid.barcelonaturisme.com/wv3/en/page/1052/gothic-quarter.html'],
  ['barcelona-es', 'culture', 'The Plaça del Rei complex includes the former royal palace and city history museum.', 'https://bid.barcelonaturisme.com/wv3/en/page/553/placa-del-rei.html'],
].map(([cityId, theme, fact, sourceUrl]) => ({ cityId, theme, fact, sourceUrl, reviewedOn: '2026-12-05', confidence: 'primary-published' }));

module.exports = facts;
