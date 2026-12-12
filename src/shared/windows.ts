export const windowSizes = {
  preview: [1060, 740], quickLook: [560, 480], settings: [860, 680],
  connection: [560, 620], hostKey: [540, 470], properties: [510, 550],
  name: [410, 175], safety: [660, 620], authorization: [570, 620], conflict: [490, 340],
} as const;

export type WindowKind = keyof typeof windowSizes;
