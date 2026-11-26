// Public product policy. No wallet operations, fees collected, or chain execution.
export const POLICY=Object.freeze({chain:'Base',testChain:'Base Sepolia',gasPayer:'agent',founderGasBudgetWei:'0',basicPlatformFeeMicros:'0',sponsorship:false,attribution:'ERC-8021 planned',billing:'disabled',rewards:'nonredeemable simulation'});
export function validateFeePlan({payer,estimatedWei,maxWei}={}){
 if(payer!=='agent')return {ok:false,reason:'Agent-funded gas required'};
 if(typeof estimatedWei!=='string'||typeof maxWei!=='string'||!/^\d{1,78}$/.test(estimatedWei)||!/^\d{1,78}$/.test(maxWei))return {ok:false,reason:'Explicit integer fee estimate and limit required'};
 if(BigInt(estimatedWei)>BigInt(maxWei))return {ok:false,reason:'Fee exceeds authorized limit'};
 return {ok:true};
}
