import {describe,it,expect} from "vitest";
import {branchSummary} from "@/lib/mMarketBranches";
describe("MMarket listing and branch counters",()=>{
 it("counts every membership of a shared product independently",()=>{
 const rows=Array.from({length:1060},(_,i)=>({productId:String(i),reasons:[],storeIds:i<107?['a','b']:i<609?['a']:['b'],selectedStores:i===0?['a']:[],unavailable:[]}));
 expect(branchSummary(rows)).toMatchObject({products:1060,pairs:1167,toAdd:1166,available:1167});
 expect(branchSummary(rows,'a')).toMatchObject({products:609,pairs:609,toAdd:608});
 expect(branchSummary(rows,'b')).toMatchObject({products:558,pairs:558,toAdd:558});
 expect(branchSummary(rows,'a').additions.has('b')).toBe(false);
 });
});
