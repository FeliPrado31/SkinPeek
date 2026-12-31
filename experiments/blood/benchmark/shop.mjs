// addShopCache + formatNightMarket, copied from SkinPeek (valorant/shop.js, misc/util.js) with "now" passed in.
import fs from "fs";
const VP="85ad13f7-3d1b-5128-9eb2-7cd8ee0b5741", KC="85ca954a-41f2-ce94-9b45-8ca3dd39a00d";
const formatNightMarket = (raw, now) => { if(!raw) return null; return {
  offers: raw.BonusStoreOffers.map(o=>({uuid:o.Offer.OfferID,realPrice:o.Offer.Cost[VP],nmPrice:o.DiscountCosts[VP],percent:o.DiscountPercent})),
  expires: Math.floor(now/1000)+raw.BonusStoreRemainingDurationInSeconds}};
const toCache = (s, now) => ({
  offers:{ offers:s.SkinsPanelLayout.SingleItemOffers,
    expires:Math.floor(now/1000)+s.SkinsPanelLayout.SingleItemOffersRemainingDurationInSeconds,
    accessory:{ offers:(s.AccessoryStore.AccessoryStoreOffers||[]).map(a=>({cost:a.Offer.Cost[KC],rewards:a.Offer.Rewards,contractID:a.ContractID})),
      expires:Math.floor(now/1000)+s.AccessoryStore.AccessoryStoreRemainingDurationInSeconds}},
  bundles:s.FeaturedBundle.Bundles.map(b=>({uuid:b.DataAssetID,expires:Math.floor(now/1000)+b.DurationRemainingInSeconds})),
  night_market:formatNightMarket(s.BonusStore,now), timestamp:now});
const [file,n,now]=[process.argv[2],+process.argv[3],+process.argv[4]];
const text=fs.readFileSync(file,"utf8"); let out="";
for(let i=0;i<n;i++) out=JSON.stringify(toCache(JSON.parse(text),now+i),null,2);
process.stdout.write(out+"\n");
