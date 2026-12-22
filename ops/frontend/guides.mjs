// Static planning examples. Never use these allocations as supplier quotes.
export const guides = [
  {
    slug:'trips-from-toronto-under-1500', label:'Toronto under C$1,500',
    title:'Trips from Toronto under C$1,500 | GlobeVoy',
    description:'Plan a short trip from Toronto with C$1,500. Compare a Montréal weekend, a Halifax break and a warmer getaway, with room for everyday expenses.',
    heading:'Where Can I Travel from Toronto for C$1,500?',
    intro:'Start with three nights in Montréal or Halifax. For a warmer break, compare four nights in Miami outside busy holiday weeks. The best fit depends on the return fare and the full cost of your stay.',
    image:'takeoff', alt:'An aircraft taking off', budget:1500,
    ideas:[
      ['Montréal · 3 nights','Stay near a métro station and spend a day walking from the Old Port to the Plateau. Compare the return airfare with a train fare separately if your dates are flexible.'],
      ['Halifax · 3 nights','Try late spring or early autumn. A room near the waterfront can save the cost of a rental car. Include the trip from the airport before comparing rates.'],
      ['Miami · 4 nights','Check resort fees and convert US dollars before comparing rooms. A lower midweek fare may be offset by a fourth hotel night. Avoid comparing a holiday weekend with an ordinary weekday.']
    ],
    example:'One adult, three nights, C$1,500 total. Set aside C$300 for meals and local travel. If you cap return flights and bags at C$600, that leaves C$600 for the room including taxes, or C$200 a night.',
    tips:'Compare nearby departure months. If the airfare is high, shorten the stay by a night before cutting the money you need for meals. Check travel documents for trips outside Canada.',
    faq:[['Will every option leave from Pearson?','This form starts at Toronto Pearson (YYZ). Check the airport on both legs. To compare another supported airport, change Departure and search again.'],['Is C$1,500 per person?','The budget is for everyone together. For two adults, a shared room may cost the same, but you need two return fares.']]
  },
  {
    slug:'multi-city-europe-trip-planner', label:'Multi-city Europe',
    title:'Multi-City Europe Trip Planner | GlobeVoy',
    description:'Compare two European routes, count usable nights and plan a realistic transport and accommodation budget before looking for multi-city trips.',
    heading:'Plan a Multi-City Europe Trip Within Your Budget',
    intro:'For seven nights, choose two bases with a straightforward connection. Count the nights after you land, then compare the cost of flying home from your last stop with returning to the first airport.',
    image:'prague', alt:'Prague cityscape', budget:3000,
    ideas:[
      ['Prague and Vienna · 7 nights','Give Prague four nights and Vienna three. Leave a half day for the move. Compare rail separately and check station access at both hotels.'],
      ['Vienna and Budapest · 6 nights','Split the stay evenly. A morning departure can leave the afternoon for the riverfront. Compare the full door-to-door time with a flight.'],
      ['Lisbon and Seville · 8 nights','Allow four nights in each city. Check the timetable before choosing a travel day. A long coach ride can use most of a sightseeing day.']
    ],
    example:'One adult, seven nights, C$3,000 total. Reserve C$600 for meals and local travel and cap flights and intercity transport at C$1,350. That leaves C$1,050 for rooms including taxes, or C$150 a night.',
    tips:'Open More options and try See more. The search compares destinations worldwide and may return a single city. It does not lock in Europe, reserve rail tickets or guarantee the routes above.',
    faq:[['When should I add a third city?','Try nine or ten nights if you want two full days in each city. Count every change of hotel and allow for late arrivals.'],['What if I land the next day?','Use the local arrival date for check-in. For an early arrival, ask about luggage storage and confirm whether early access would cost an extra night.']]
  },
  {
    slug:'where-can-i-travel-on-my-budget', label:'Travel by budget',
    title:'Where Can I Travel on My Budget? | GlobeVoy',
    description:'Start with a total party budget. Compare short domestic breaks with longer international trips and see how dates, group size and extra stops affect the plan.',
    heading:'Where Can I Travel on My Budget?',
    intro:'Subtract everyday spending first. Divide the money left after transport by the number of nights to see what you can spend on accommodation. Try changing just one thing at a time, starting with your departure month.',
    image:'lisbon', alt:'A view over Lisbon', budget:2000,
    ideas:[
      ['C$750–1,500 · nearby breaks','For one adult leaving Toronto, compare two or three nights in Ottawa or Montréal. A nearby airport and public transit can matter more than a discounted room.'],
      ['C$1,500–2,500 · one base','For one adult, try four to six nights in Vancouver or Mexico City. Compare different months and check the price of getting from the airport to your neighbourhood.'],
      ['C$2,500 and up · a second stop','For one adult on a week away, compare a single stay in Lisbon with splitting the week between Lisbon and Porto. Include the transfer day and the journey home.']
    ],
    example:'Two adults sharing one room for four nights on C$2,000. Reserve C$400 for meals and local travel. A transport limit of C$800 for both people leaves C$800 for the room including taxes, or C$200 per night.',
    tips:'Enter your own airport, currency and total party budget. Change the number of adults, then use More options to compare a relaxed pace with more stops. Examples use Canadian dollars.',
    faq:[['Why do results change with my airport?','Flight frequency and available connections affect both cost and usable days away. Include the cost of reaching any alternative airport.'],['Is a second city worth it?','Compare an extra fare and two terminal transfers with a day trip from your first base. Keep one base if the move leaves little time to explore.']]
  }
];

export function renderGuide(g, home, bundle) {
  function section(start,end) {
    const i=home.indexOf(start), j=home.indexOf(end,i);
    if(i<0 || j<0) throw Error('Missing shared homepage component '+start);
    return home.slice(i,j+end.length);
  }
  const form=section('<form class="search"','</form>')
    .replace('id="budget"', 'id="budget" value="'+g.budget+'"')
    .replace('Show my trips','Show My Trips');
  const foot=section('<footer>','</footer>');
  return `<!doctype html>
<html lang="en"><head>
${section('<meta charset','</head>').replace(/<link rel="stylesheet"[^>]+>/g,'').replace(/<title>.*?<\/title>|<meta name="description"[^>]+>|<\/head>/g,'')}
<link rel="stylesheet" href="/styles/${bundle}"></head>
<body class="guide" data-guide="${g.slug}">
${section('<svg class="sr-only"','</svg>')}
<a class="skip" href="#search">Skip to trip search</a>
<div class="guide-bar">${section('<header class="topbar"','</header>')}</div>
<main class="frame">
<nav aria-label="Breadcrumb"><a href="/">Home</a> / ${g.label}</nav>
<div class="intro"><div><h1>${g.heading}</h1><p>${g.intro}</p></div>
<img src="/assets/media/scenes/${g.image}.jpg" alt="${g.alt}" width="1280" height="720" fetchpriority="high"></div>
<div class="planner">${form}<noscript>Enable JavaScript to check flights and stays.</noscript></div>
<h2>Trips to compare</h2><p>Planning ideas only. Prices and availability change. Search results may include other destinations.</p>
<div class="ideas">${g.ideas.map(([name,copy])=>`<article><h3>${name}</h3><p>${copy}</p><a href="#search" data-idea>Compare from my airport</a></article>`).join('')}</div>
<div class="advice"><section><h2>Example budget</h2><p>${g.example}</p><p>These are spending limits. Allow extra for insurance, entry fees and activities or reduce the other limits.</p><a href="/trust.html">How pricing works</a></section>
<section><h2>Before you search</h2><p>${g.tips}</p><a href="/how-it-works.html">How GlobeVoy works</a></section></div>
<h2>Common questions</h2>${g.faq.map(([q,a])=>`<details><summary>${q}</summary><p>${a}</p></details>`).join('')}
<h2>More travel guides</h2><nav class="related" aria-label="Related guides">${guides.filter(i=>i!==g).map(i=>`<a href="/${i.slug}">${i.heading}</a>`).join('')}</nav></main>
${foot}
${home.slice(home.indexOf('</footer>')+9)}`;
}
