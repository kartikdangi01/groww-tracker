const administrative = /\b(?:intimation of receipt(?: of)?|intimation(?: regarding| about| of)?|please find attached(?: below)?|attached below(?: the mail)?|attached herewith|as per attached|enclosed herewith|please take.*on record|kindly take.*on record|for your information and records)\b[:\s,-]*/gi;

export function filingBrief(event) {
  const summary = event.description.replace(administrative, " ").replace(/\s+/g, " ").trim();
  const type = event.type;
  const hasAmount = /(?:₹|\brs\.?|\binr)\s*[\d,.]+|\b[\d,.]+\s*(?:crore|cr\b|lakhs?|million|billion|%|mw\b|gw\b)/i.test(summary);
  const hasDirection = /\b(?:upgrade[ds]?|downgrade[ds]?|rose|rise[sn]?|fell|fall[sn]?|grew|growth|cuts?|raised?|cancel(?:led|ed)|approved|rejected|imposed|dismissed)\b/i.test(summary);
  const hasEventDetail = /\b(?:from|with|against|for|valued at|to acquire)\s+(?:the\s+)?[a-z0-9][\w&.-]*(?:\s+[\w&.-]+){1,5}/i.test(summary);
  if (!summary || /^(?:copy|letter|attachment|document|communication|the same|receipt|notice)(?:\s+(?:attached|enclosed|received))?[.\s]*$/i.test(summary)) {
    return { summary: "See the original filing for details.", useful: false };
  }
  const useful = Boolean(hasAmount || hasDirection
    || (type !== "Results" && type !== "Earnings or investor call" && hasEventDetail));
  return { summary: useful ? summary : "Short exchange notice. Open the filing for details.", useful };
}

const escape = value => String(value ?? "").replace(/[&<>"']/g, character =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);

export function digestAttachment(day, items, formatMove) {
  const rows = items.map((item, index) => {
    const company = item.exchange ? item.title.replace(/\s+\(\d{6}\)$/, "") || item.key : "";
    const source = item.exchange || item.publisher;
    const summary = item.exchange ? item.summary : item.title;
    const move = formatMove(item) || "Not fetched";
    const details = item.exchange && !item.useful ? item.description : summary;
    return "<tr><td>" + (index + 1) + "</td><td>" + escape(company) + "</td><td>" + escape(item.tone)
      + "</td><td>" + escape(item.type || "Media report") + "</td><td>" + escape(move) + "</td><td>"
      + escape(summary) + (details !== summary ? "<br><small>" + escape(details) + "</small>" : "")
      + "</td><td><a href=\"" + escape(item.link) + "\">" + escape(source) + "</a></td></tr>";
  });
  return {
    name: "other-companies-" + day + ".html",
    contentType: "text/html",
    text: "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><title>Other companies</title>"
      + "<style>body{font:15px system-ui;margin:2rem}table{border-collapse:collapse;width:100%}th,td{padding:.5rem;border-bottom:1px solid #ddd;text-align:left;vertical-align:top}</style>"
      + "<h1>Other companies · " + escape(day) + "</h1><p>" + items.length
      + " matched items. Each source links to the original. Day moves are fetched for email highlights.</p>"
      + "<table><thead><tr><th>#</th><th>Company</th><th>Tone</th><th>Type</th><th>Day move</th><th>Details</th><th>Source</th></tr></thead><tbody>"
      + rows.join("") + "</tbody></table></html>"
  };
}
