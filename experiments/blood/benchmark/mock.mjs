// Stand-in for Riot and valorant-api: http://127.0.0.1:PORT/<host>/<path>. Checks what the client sends.
import http from "http"; import fs from "fs";
const b64=o=>Buffer.from(JSON.stringify(o)).toString("base64url"), T=`h.${b64({sub:"puuid-1",exp:4e9})}.s`, I=`h.${b64({sub:"puuid-1"})}.i`;
const store=fs.readFileSync(process.argv[3]||"storefront.json");
http.createServer((q,r)=>{let b="";q.on("data",d=>b+=d).on("end",()=>{
 const u=q.url, auth=q.headers.authorization==="Bearer "+T; const send=(s,j,h={})=>{r.writeHead(s,{"content-type":"application/json",...h});r.end(Buffer.isBuffer(j)?j:JSON.stringify(j))};
 console.error(q.method,u.split("?")[0]);
 if(u.startsWith("/auth.riotgames.com/authorize")){const c=q.headers.cookie||"";
  if(c.includes("cf=block"))return send(403,{});
  return send(303,{}, {location:c.includes("ssid=good")?`https://playvalorant.com/opt_in#access_token=${T}&scope=openid&iss=x&id_token=${I}&token_type=Bearer&expires_in=3600`:"/login?client_id=x"})}
 if(u==="/valorant-api.com/v1/version")return send(200,{status:200,data:{riotClientVersion:"release-12.00-shipping-1-1",branch:"release"}});
 let m; if(m=u.match(/skinlevels\/([^?]+)/))return m[1].startsWith("fb5a")?send(404,{status:404}):send(200,{status:200,data:{uuid:m[1],displayName:"Skin ñ "+m[1].slice(0,4),levelItem:null}});
 if(!auth)return send(401,{});
 if(q.method==="POST"&&u.endsWith("/api/token/v1"))return send(200,{entitlements_token:"ENT"});
 if(q.method==="PUT"&&u.endsWith("/product/valorant")&&JSON.parse(b).id_token===I)return send(200,{token:"x",affinities:{pbe:"pbe",live:"latam"}});
 if(q.method==="POST"&&u==="/pd.na.a.pvp.net/store/v3/storefront/puuid-1"&&q.headers["x-riot-entitlements-jwt"]==="ENT"&&q.headers["x-riot-clientversion"]?.startsWith("release-")&&JSON.parse(Buffer.from(q.headers["x-riot-clientplatform"],"base64")).platformType==="PC"&&b==="{}")return send(200,store);
 send(418,{unexpected:u,b})})}).listen(+process.argv[2],"127.0.0.1");
