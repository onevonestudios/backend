/**
 * English country/region display names (ISO 3166-1 via Intl). Cached for validation + meta endpoint.
 */
let sortedNames: string[] | null = null;
let allowedSet: Set<string> | null = null;

// ISO 3166-1 alpha-2 region codes (countries + many territories).
// Used as a fallback when Intl.supportedValuesOf('region') is unavailable.
const ISO_ALPHA2_REGION_CODES: string[] = [
  'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AO', 'AQ', 'AR', 'AS', 'AT', 'AU', 'AW', 'AX', 'AZ',
  'BA', 'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR', 'BS',
  'BT', 'BV', 'BW', 'BY', 'BZ', 'CA', 'CC', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL', 'CM', 'CN',
  'CO', 'CR', 'CU', 'CV', 'CW', 'CX', 'CY', 'CZ', 'DE', 'DJ', 'DK', 'DM', 'DO', 'DZ', 'EC', 'EE',
  'EG', 'EH', 'ER', 'ES', 'ET', 'FI', 'FJ', 'FK', 'FM', 'FO', 'FR', 'GA', 'GB', 'GD', 'GE', 'GF',
  'GG', 'GH', 'GI', 'GL', 'GM', 'GN', 'GP', 'GQ', 'GR', 'GS', 'GT', 'GU', 'GW', 'GY', 'HK', 'HM',
  'HN', 'HR', 'HT', 'HU', 'ID', 'IE', 'IL', 'IM', 'IN', 'IO', 'IQ', 'IR', 'IS', 'IT', 'JE', 'JM',
  'JO', 'JP', 'KE', 'KG', 'KH', 'KI', 'KM', 'KN', 'KP', 'KR', 'KW', 'KY', 'KZ', 'LA', 'LB', 'LC',
  'LI', 'LK', 'LR', 'LS', 'LT', 'LU', 'LV', 'LY', 'MA', 'MC', 'MD', 'ME', 'MF', 'MG', 'MH', 'MK',
  'ML', 'MM', 'MN', 'MO', 'MP', 'MQ', 'MR', 'MS', 'MT', 'MU', 'MV', 'MW', 'MX', 'MY', 'MZ', 'NA',
  'NC', 'NE', 'NF', 'NG', 'NI', 'NL', 'NO', 'NP', 'NR', 'NU', 'NZ', 'OM', 'PA', 'PE', 'PF', 'PG',
  'PH', 'PK', 'PL', 'PM', 'PN', 'PR', 'PS', 'PT', 'PW', 'PY', 'QA', 'RE', 'RO', 'RS', 'RU', 'RW',
  'SA', 'SB', 'SC', 'SD', 'SE', 'SG', 'SH', 'SI', 'SJ', 'SK', 'SL', 'SM', 'SN', 'SO', 'SR', 'SS',
  'ST', 'SV', 'SX', 'SY', 'SZ', 'TC', 'TD', 'TF', 'TG', 'TH', 'TJ', 'TK', 'TL', 'TM', 'TN', 'TO',
  'TR', 'TT', 'TV', 'TW', 'TZ', 'UA', 'UG', 'UM', 'US', 'UY', 'UZ', 'VA', 'VC', 'VE', 'VG', 'VI',
  'VN', 'VU', 'WF', 'WS', 'YE', 'YT', 'ZA', 'ZM', 'ZW',
];

function buildSortedCountryNames(): string[] {
  try {
    const intl = Intl as unknown as {
      supportedValuesOf?: (key: string) => string[];
    };
    const codes =
      typeof intl.supportedValuesOf === 'function'
        ? intl.supportedValuesOf('region').filter((c) => /^[A-Z]{2}$/.test(c) && c !== 'ZZ')
        : ISO_ALPHA2_REGION_CODES;
    const dn = new Intl.DisplayNames(['en'], { type: 'region' });
    const names: string[] = [];
    for (const code of codes) {
      try {
        const n = dn.of(code);
        if (n && n !== code) names.push(n);
      } catch {
        // Some runtimes may reject specific region subtags — skip safely.
      }
    }
    return [...new Set(names)].sort((a, b) => a.localeCompare(b));
  } catch {
    return fallbackCountryNames();
  }
}

function fallbackCountryNames(): string[] {
  return [
    'Canada',
    'Nigeria',
    'United Kingdom',
    'United States',
  ].sort((a, b) => a.localeCompare(b));
}

export function getPilotCountryNamesSorted(): string[] {
  if (!sortedNames) {
    sortedNames = buildSortedCountryNames();
    allowedSet = new Set(sortedNames);
  }
  return sortedNames;
}

export function isAllowedPilotCountry(country: string): boolean {
  getPilotCountryNamesSorted();
  return allowedSet!.has(country.trim());
}
