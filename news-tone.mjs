const metrics = String.raw`(?:net\s+)?(?:profit|earnings|revenue|sales|margin|ebitda|eps)`;
const rising = String.raw`(?:rise[sn]?|rose|grow(?:s|th)?|grew|increase[sd]?|jump(?:s|ed)?|surge[sd]?|soar(?:s|ed)?|up|improve[sd]?)`;
const falling = String.raw`(?:fall[sn]?|fell|decline[sd]?|drop(?:s|ped)?|decrease[sd]?|slump(?:s|ed)?|down|shrink[sn]?|shrank|contract(?:s|ed)?)`;
function metricMove(direction) {
  return new RegExp("\\b" + metrics + "\\b(?:\\s+(?:is|was|are|were|after tax|year over year|q[1-4]|yoy)){0,3}\\s+" + direction + "\\b", "i");
}
const positiveMetric = metricMove(rising);
const negativeMetric = metricMove(falling);
const positiveEvents = /\b(?:order win|(?:wins|bags|secures|awarded|received|receives|receipt of).{0,48}(?:order|contract)|credit rating (?:was )?upgraded|(?:credit|rating) upgrade|wins? regulatory approval|receives? regulatory approval|raises? (?:its )?(?:(?:annual|full[- ]year|quarterly|earnings|profit|revenue) )?guidance|returns? to profit|turns? profitable|beats? (?:earnings )?estimates)\b/i;
const negativeEvents = /\b(?:rating downgrade|credit rating (?:was )?downgraded|cuts? (?:its )?(?:(?:annual|full[- ]year|quarterly|earnings|profit|revenue) )?guidance|miss(?:es|ed)? (?:earnings )?estimates|(?:order|contract) (?:was )?(?:cancelled|canceled|terminated)|(?:receives?|received|faces?|issued|imposed|levied).{0,26}(?:tax demand|penalty|fraud allegations)|(?:payment|debt|loan) default|files? for insolvency|widens? (?:net )?loss|(?:net )?loss (?:widens?|widened|increases?|increased))\b/i;

export function newsTone(text) {
  // Explicit uncertainty defeats a directional guess based on a short headline.
  if (/\b(?:unconfirmed|rumou?r|denies|denied|clarification|no material|no evidence|speculation)\b/i.test(text)) {
    return "Neutral";
  }
  const positive = positiveMetric.test(text) || positiveEvents.test(text);
  const negative = negativeMetric.test(text) || negativeEvents.test(text);
  if (positive && negative) return "Mixed";
  if (positive) return "Positive";
  if (negative) return "Negative";
  return "Neutral";
}

