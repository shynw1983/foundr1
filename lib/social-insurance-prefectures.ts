// Earlier workbook imports stored these sheet names in the premium tables.
export const legacySocialInsurancePrefectures = {
  "東京県": "東京都",
  "京都": "京都府",
  "大阪県": "大阪府"
};

const canonicalNames = new Map(Object.entries(legacySocialInsurancePrefectures));

export function getSocialInsurancePrefecture(name: string) {
  return canonicalNames.get(name) ?? name;
}
