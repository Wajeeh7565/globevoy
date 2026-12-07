'use strict';
function options(headers={}) {
  const values=Object.fromEntries(Object.entries(headers||{}).map(([key,value])=>[key.toLowerCase(),value]));
  return {verifiedAlternativeSession:values['x-gv-alternative-session'],verifiedAlternativeToken:values['x-gv-alternative-token']};
}
module.exports={options};
