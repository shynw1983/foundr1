import { deliveryPlatformRules, projectDeliveryName } from './delivery-menu-publishing.ts';

export function nativePublicationName(platform: 'rocket_now' | 'demae_can', node: {kind: string; name: string; displayNames: Record<string, string>}) {
  const rule=deliveryPlatformRules[platform];
  const full=projectDeliveryName(platform,node.name,node.displayNames,undefined,rule,node.kind==='option'?'option':'item');
  const limit=node.kind==='option_group'?50:255;
  if(platform!=='demae_can'||full.length<=limit)return full;
  // The merchant group form limits names to 50 characters. Keep the complete
  // source Japanese name; omit optional appended translations before ever
  // truncating the source name. An overlong source itself stays an error.
  const bilingual=projectDeliveryName(platform,node.name,{zh:node.displayNames.zh},undefined,rule);
  return bilingual.length<=limit?bilingual:projectDeliveryName(platform,node.name,{},undefined,rule);
}
