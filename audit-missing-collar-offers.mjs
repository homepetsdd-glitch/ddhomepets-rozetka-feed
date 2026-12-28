// Preserve vanished Collar dropship offers as unavailable with zero stock, except the explicitly verified live-stock recovery for article 3539.
// Never changes prices or photos; own/manual articles remain protected.
import fs from "node:fs";
import zlib from "node:zlib";
const REPORT = "_site/missing-collar-offers-audit.json";
const PREVIOUS_URL = "https://homepetsdd-glitch.github.io/ddhomepets-rozetka-feed/feed.xml";
const currentXml = fs.readFileSync("_site/feed.xml", "utf8");
const readLines = (p) => new Set(fs.readFileSync(p, "utf8").split(/\r?\n/).map(x => x.trim()).filter(Boolean));
const own = readLines("own-manual-collar-vendorcodes.txt");
const excluded = readLines("excluded-offerids.txt");
const deleted = new Set([...readLines("permanently-deleted-collar-vendorcodes.txt")].map(x=>x.toLowerCase()));
const dropship = new Set(zlib.gunzipSync(Buffer.from(fs.readFileSync("collar-dropship-vendorcodes.gz.b64", "utf8").trim(), "base64")).toString("utf8").split(/\r?\n/).map(x=>x.trim()).filter(Boolean));
function tag(xml, name) {
  const m = xml.match(new RegExp("<" + name + "\\b[^>]*>([\\s\\S]*?)<\\/" + name + ">", "i"));
  return m ? m[1].replace(/^<!\[CDATA\[/, "").replace(/\]\]>$/, "").trim() : "";
}
function blocks(xml) { return xml.match(/<offer\b[\s\S]*?<\/offer>/gi) || []; }
function offers(xml) {
  return (xml.match(/<offer\b[\s\S]*?<\/offer>/gi) || []).map(block => {
    const m = block.match(/<offer\b[^>]*\bid=(["'])([^"']+)\1/i);
    return {id:m?.[2] || "", article:tag(block,"article") || tag(block,"vendorCode") || tag(block,"code"), stock:Number(tag(block,"stock_quantity") || tag(block,"quantity_in_stock") || 0), available:/<offer\b[^>]*\bavailable=["']true["']/i.test(block)};
  }).filter(x=>x.id);
}
const current = offers(currentXml);
const liveRecoveryFile = "_site/.rozetka-3539-live-stock.json";
let liveRecovery = null;
if (fs.existsSync(liveRecoveryFile)) {
  liveRecovery = JSON.parse(fs.readFileSync(liveRecoveryFile, "utf8"));
  fs.unlinkSync(liveRecoveryFile);
}
const recoveryQty = liveRecovery?.id === "3175112961" && liveRecovery?.article === "3539" &&
  Number.isSafeInteger(liveRecovery.quantity) && liveRecovery.quantity > 4 &&
  !current.some(x => x.article === "3539") ? liveRecovery.quantity : 0;
const ids = new Set(current.map(x=>x.id));
let report = {mode:"zero_stock_carryover", generated_at:new Date().toISOString(), reference:PREVIOUS_URL, current_offers:current.length, warnings:[], missing:[]};
try {
  const response = await fetch(PREVIOUS_URL, {headers:{"Cache-Control":"no-cache"}});
  if (!response.ok) throw new Error("Previous feed HTTP " + response.status);
  const previous = offers(await response.text());
  // The current source can be slightly smaller than 3000 before zero-stock
  // carryover. The final published feed is still required to have >=3000 offers.
  if (previous.length < 3000 || current.length < 2800) {
    throw new Error("Incomplete feed: previous=" + previous.length + ", current=" + current.length);
  }
  report.previous_offers = previous.length;
  const missingAll = previous.filter(x => !ids.has(x.id) && !excluded.has(x.id) && !deleted.has(x.article.toLowerCase()));
  report.missing_total = missingAll.length;
  report.missing = missingAll.filter(x => x.article && dropship.has(x.article) && !own.has(x.article));
  report.missing_unexplained = missingAll.length - report.missing.length;
  // Previous runs intentionally retain vanished Collar dropship offers as
  // unavailable with stock=0. Do not repeatedly count those safe carryovers
  // as *new* losses on every subsequent run.
  const previouslyUnavailable = missingAll.filter(x => !x.available && x.stock === 0);
  const newlyMissingActive = missingAll.filter(x => x.available || x.stock !== 0);
  report.previously_unavailable_missing = previouslyUnavailable.length;
  report.newly_missing_active = newlyMissingActive.length;
  console.log("Missing offer comparison:", JSON.stringify({
    previous: previous.length,
    current: current.length,
    missing_total: missingAll.length,
    already_zero_stock: previouslyUnavailable.length,
    newly_missing_active: newlyMissingActive.length,
    safe_carryover_eligible: report.missing.length,
    unexplained: report.missing_unexplained
  }));
  // Keep the strict cap for products that were still active in the previous feed.
  // Every restored offer is still checked against the Collar dropship allowlist,
  // excluded IDs, and owned stock, and is always restored with zero stock.
  const maxMissing = Math.min(220, Math.ceil(previous.length * 0.07));
  if (newlyMissingActive.length > maxMissing) {
    throw new Error("Safety stop: " + newlyMissingActive.length +
      " newly vanished active offers exceeds " + maxMissing +
      " (already unavailable: " + previouslyUnavailable.length + ")");
  }
  if (report.missing_unexplained > 30) {
    throw new Error("Safety stop: " + report.missing_unexplained + " missing offers are not eligible for safe zero-stock carryover");
  }
} catch (e) {
  report.warnings.push("Comparison unavailable: " + String(e.message || e));
}
if (report.warnings.length) {
  throw new Error("Cannot safely compare with previous feed: " + report.warnings.join("; "));
}
if (report.missing.length > 0) {
  const prevResponse = await fetch(PREVIOUS_URL);
  if (!prevResponse.ok) throw new Error("Previous feed cannot be fetched for restoration");
  const previousBlocks = blocks(await prevResponse.text());
  const missingIds = new Set(report.missing.map(x=>x.id));
  const rescued = previousBlocks.filter(block => {
    const id=(block.match(/<offer\b[^>]*\bid=["']([^"']+)["']/i)||[])[1];
    return id && missingIds.has(id);
  }).map(block => {
    const recoveryId = (block.match(/<offer\b[^>]*\bid=(["'])([^"']+)\1/i)||[])[2];
    const article = tag(block,"article") || tag(block,"vendorCode") || tag(block,"code");
    const qty = recoveryId === "3175112961" && article === "3539" ? recoveryQty : 0;
    const flag = qty > 0 ? "true" : "false";
    if (qty > 0) report.live_recovered = {id: recoveryId, article, stock: qty};
    let x=block.replace(/(<offer\b[^>]*\bavailable\s*=\s*)["'][^"']*["']/i, '$1"'+flag+'"');
    if(!/<offer\b[^>]*\bavailable\s*=/i.test(x)) x=x.replace(/<offer\b/,'<offer available="'+flag+'"');
    if(/<stock_quantity\b[^>]*>[\s\S]*?<\/stock_quantity>/i.test(x)) x=x.replace(/<stock_quantity\b[^>]*>[\s\S]*?<\/stock_quantity>/i,'<stock_quantity>'+qty+'</stock_quantity>');
    else x=x.replace(/<\/offer>/i,'<stock_quantity>'+qty+'</stock_quantity></offer>');
    return x;
  });
  if(rescued.length!==missingIds.size) throw new Error("Missing offer restoration incomplete");
  if(!/<\/offers>/i.test(currentXml)) throw new Error("Cannot find closing offers tag");
  fs.writeFileSync("_site/feed.xml", currentXml.replace(/<\/offers>/i, rescued.join("\n")+"\n</offers>"),"utf8");
  report.restored_as_unavailable=rescued.length-(report.live_recovered ? 1 : 0);
  console.log("Restored missing Collar dropship offers with ZERO stock:",report.restored_as_unavailable,"live recovery:",JSON.stringify(report.live_recovered || null));
}
for (const offer of offers(fs.readFileSync("_site/feed.xml","utf8"))) {
  if (excluded.has(offer.id) || deleted.has(offer.article.toLowerCase())) throw new Error("Safety stop: blocked offer present after restoration: " + offer.id);
}
fs.writeFileSync(REPORT, JSON.stringify(report,null,2)+"\n","utf8");
console.log("Missing Collar offers audited:",report.missing.length,"warnings:",report.warnings.join("; "));
