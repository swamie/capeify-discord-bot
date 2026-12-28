// Banner colours per panel.
// bg: [dark corner, bright corner]   glow: colour behind the cape
// texture: which real cape to show (see capes.json: experience purpleheart menace home copper followers moonlight crafter)
// texture2: a second real cape, drawn behind the first
// cape/emblem: used for confetti colours, and as a drawn fallback if no texture is set
module.exports = {
  default: { bg: ['#160E30', '#5B2BD9'], glow: 'rgba(140,200,90,0.28)', texture: 'experience', cape: ['#301F47', '#8BB656', '#BE886C'] },
  shop: { bg: ['#160E30', '#5B2BD9'], glow: 'rgba(140,200,90,0.28)', texture: 'experience', cape: ['#7AA247', '#BE886C', '#FFFFFF'] },
  supplier: { bg: ['#1E1006', '#A8642E'], glow: 'rgba(255,220,160,0.3)', texture: 'crafter', cape: ['#AB673B', '#E9E9E9', '#B89560'] },
  vouches: { bg: ['#1A0710', '#E1054C'], glow: 'rgba(53,186,190,0.35)', texture: 'followers', cape: ['#35BABE', '#FFFFFF', '#E1054C'] },
  middleman: { bg: ['#03243F', '#0B8FC0'], glow: 'rgba(137,255,255,0.35)', texture: 'home', cape: ['#47C8FD', '#89FFFF', '#6EBB5C'] },
  golemhero: { bg: ['#0B1E3A', '#4B8FD6'], glow: 'rgba(255,255,255,0.3)', texture: 'snowgolem', texture2: 'hero', cape: ['#FFFFFF', '#BFE3FF', '#E8B04B'] },
  showdown: { bg: ['#07203A', '#2FA9D9'], glow: 'rgba(200,240,255,0.35)', texture: 'avalanche', cape: ['#FFFFFF', '#BFE9FF', '#7FD0F5'] },
  trading: { bg: ['#0B2620', '#3B8F78'], glow: 'rgba(227,130,108,0.38)', texture: 'copper', cape: ['#E3826C', '#6EC59F', '#C26B4C'] },
  guide: { bg: ['#1C0B45', '#7D3AF0'], glow: 'rgba(240,240,255,0.32)', texture: 'purpleheart', cape: ['#8F48FF', '#F0F0FF', '#5B1AC8'] },
  rules: { bg: ['#1A080C', '#A52C40'], glow: 'rgba(216,104,255,0.35)', texture: 'menace', cape: ['#D868FF', '#A52C40', '#EB90FF'] },
  tos: { bg: ['#12161C', '#2C5758'], glow: 'rgba(255,255,255,0.18)', texture: 'followers', cape: ['#35BABE', '#FFFFFF', '#E1054C'] },
  news: { bg: ['#2A0F06', '#C26B4C'], glow: 'rgba(110,197,159,0.38)', texture: 'copper', cape: ['#E3826C', '#6EC59F', '#C26B4C'] },
  tagperks: { bg: ['#241304', '#C98A2B'], glow: 'rgba(255,240,200,0.3)', texture: 'crafter', cape: ['#B89560', '#E9E9E9', '#AB673B'] },
  giveaways: { bg: ['#250A3D', '#B04CFF'], glow: 'rgba(255,255,255,0.3)', texture: 'purpleheart', cape: ['#F0F0FF', '#8F48FF', '#E8E8FF'] },
  welcome: { bg: ['#0A0E17', '#1A8FD4'], glow: 'rgba(140,200,90,0.3)', texture: 'experience', cape: ['#33BFFF', '#FFFFFF', '#7AA247'] },
  payments: { bg: ['#06221E', '#0E9F7E'], glow: 'rgba(255,255,255,0.25)', texture: 'home', cape: ['#47C8FD', '#FFFFFF', '#6EBB5C'] },
  support: { bg: ['#120A2E', '#3D5AFE'], glow: 'rgba(216,104,255,0.32)', texture: 'menace', cape: ['#D868FF', '#FFFFFF', '#A52C40'] },
  verify: { bg: ['#06221E', '#1F8F5A'], glow: 'rgba(140,200,90,0.32)', texture: 'crafter', cape: ['#7AA247', '#FFFFFF', '#AB673B'] },
  roles: { bg: ['#1B0B2E', '#C23FA3'], glow: 'rgba(195,241,243,0.35)', texture: 'moonlight', cape: ['#C3F1F3', '#FFFFFF', '#F49BE0'] },
  prices: { bg: ['#06221E', '#1F8F5A'], glow: 'rgba(140,200,90,0.32)', texture: 'experience', cape: ['#7AA247', '#FFFFFF', '#BE886C'] },
  faq: { bg: ['#03182A', '#1E6FA8'], glow: 'rgba(195,241,243,0.35)', texture: 'moonlight', cape: ['#C3F1F3', '#80D8DB', '#FFFFFF'] },
  'strip-support': { bg: ['#120A2E', '#3D5AFE'], glow: 'rgba(216,104,255,0.32)', texture: 'menace', cape: ['#D868FF', '#FFFFFF', '#A52C40'] },
  'strip-order': { bg: ['#160E30', '#5B2BD9'], glow: 'rgba(140,200,90,0.28)', texture: 'experience', cape: ['#7AA247', '#BE886C', '#FFFFFF'] },
  'strip-delivered': { bg: ['#03243F', '#0B8FC0'], glow: 'rgba(137,255,255,0.35)', texture: 'home', cape: ['#47C8FD', '#89FFFF', '#6EBB5C'] },
  'strip-vouch': { bg: ['#1A0710', '#E1054C'], glow: 'rgba(53,186,190,0.35)', texture: 'followers', cape: ['#35BABE', '#FFFFFF', '#E1054C'] },
  'strip-giveaway': { bg: ['#250A3D', '#B04CFF'], glow: 'rgba(255,255,255,0.3)', texture: 'purpleheart', cape: ['#F0F0FF', '#8F48FF', '#E8E8FF'] },
  'strip-deal': { bg: ['#00101F', '#1A4D6B'], glow: 'rgba(150,224,227,0.4)', texture: 'moonlight', cape: ['#C3F1F3', '#80D8DB', '#D7F8FA'] },
};
