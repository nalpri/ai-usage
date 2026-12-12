import {
  type CampaignLabelOverrideMutation,
  parseCampaignLabelOverrideMutation,
} from '@ai-usage/report-core/campaign-label';

export const campaignRenameMutation = (campaignKey: string, label: string): CampaignLabelOverrideMutation =>
  parseCampaignLabelOverrideMutation({ campaignKey, label });

export const campaignResetMutation = (campaignKey: string): CampaignLabelOverrideMutation =>
  parseCampaignLabelOverrideMutation({ campaignKey, label: null });
