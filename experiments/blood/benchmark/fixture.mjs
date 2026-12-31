// Synthetic storefront with the shape of Riot's store/v3/storefront reply (no real account data).
import fs from "fs"; import crypto from "crypto";
let n=0; const u=()=>{const h=crypto.createHash("md5").update("skinpeek"+n++).digest("hex");return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`};
const VP="85ad13f7-3d1b-5128-9eb2-7cd8ee0b5741",KC="85ca954a-41f2-ce94-9b45-8ca3dd39a00d",SK="e7c63390-eda7-46e0-bb7a-a6abdacd2433";
const offer=(c,v)=>{const id=u();return{OfferID:id,IsDirectPurchase:true,StartDate:"2026-12-31T00:00:00Z",Cost:{[c]:v},Rewards:[{ItemTypeID:SK,ItemID:id,Quantity:1}]}};
const bundle=()=>{const items=Array.from({length:8},(_,i)=>({Item:{ItemTypeID:SK,ItemID:u(),Amount:1},BasePrice:1775+i*100,CurrencyID:VP,DiscountPercent:0.33,DiscountedPrice:1189+i*67,IsPromoItem:false}));
return{ID:u(),DataAssetID:u(),CurrencyID:VP,Items:items,ItemOffers:items.map(i=>({BundleItemOfferID:u(),Offer:offer(VP,i.BasePrice),DiscountPercent:0.33,DiscountedCost:{[VP]:i.DiscountedPrice}})),TotalBaseCost:{[VP]:17000},TotalDiscountedCost:{[VP]:11390},TotalDiscountPercent:0.33,DurationRemainingInSeconds:600000,WholesaleOnly:false}};
const so=[1775,875,2175,1275].map(p=>offer(VP,p)); const bs=[bundle(),bundle()];
const j={FeaturedBundle:{Bundle:bs[0],Bundles:bs,BundleRemainingDurationInSeconds:600000},
SkinsPanelLayout:{SingleItemOffers:so.map(o=>o.OfferID),SingleItemStoreOffers:so,SingleItemOffersRemainingDurationInSeconds:41234},
UpgradeCurrencyStore:{UpgradeCurrencyOffers:[{OfferID:u(),StorefrontItemID:u(),Offer:offer(VP,1600),DiscountedPercent:0}]},
AccessoryStore:{AccessoryStoreOffers:[4000,3000,2500,4500].map(p=>({Offer:offer(KC,p),ContractID:u()})),AccessoryStoreRemainingDurationInSeconds:300000,StorefrontID:u()},
BonusStore:{BonusStoreOffers:[1775,2175,1275,875,4350,1775].map(p=>({BonusOfferID:u(),Offer:offer(VP,p),DiscountPercent:35,DiscountCosts:{[VP]:Math.floor(p*.65)},IsSeen:true})),BonusStoreRemainingDurationInSeconds:500000}};
fs.writeFileSync("storefront.json",JSON.stringify(j));
delete j.BonusStore; fs.writeFileSync("storefront-nonm.json",JSON.stringify(j));
