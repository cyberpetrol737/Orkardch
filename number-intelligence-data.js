'use strict';
// Offline numbering data: ITU-T E.164 country calling codes plus a compact set of national numbering rules.
// It is deliberately modest and honest. Where Orkardch has no rule, it says "not determinable offline".
// Rules are approximations of public national numbering plans and can lag behind regulator changes.

// ISO|Country|Calling code
const COUNTRY_TABLE = `US|United States|1;CA|Canada|1;AG|Antigua and Barbuda|1;AI|Anguilla|1;AS|American Samoa|1;BB|Barbados|1;BM|Bermuda|1;BS|Bahamas|1;DM|Dominica|1;DO|Dominican Republic|1;GD|Grenada|1;GU|Guam|1;JM|Jamaica|1;KN|Saint Kitts and Nevis|1;KY|Cayman Islands|1;LC|Saint Lucia|1;MP|Northern Mariana Islands|1;MS|Montserrat|1;PR|Puerto Rico|1;SX|Sint Maarten|1;TC|Turks and Caicos Islands|1;TT|Trinidad and Tobago|1;VC|Saint Vincent and the Grenadines|1;VG|British Virgin Islands|1;VI|US Virgin Islands|1;
RU|Russia|7;KZ|Kazakhstan|7;EG|Egypt|20;SS|South Sudan|211;MA|Morocco|212;DZ|Algeria|213;TN|Tunisia|216;LY|Libya|218;GM|Gambia|220;SN|Senegal|221;MR|Mauritania|222;ML|Mali|223;GN|Guinea|224;CI|Ivory Coast|225;BF|Burkina Faso|226;NE|Niger|227;TG|Togo|228;BJ|Benin|229;MU|Mauritius|230;LR|Liberia|231;SL|Sierra Leone|232;GH|Ghana|233;NG|Nigeria|234;TD|Chad|235;CF|Central African Republic|236;CM|Cameroon|237;CV|Cape Verde|238;ST|Sao Tome and Principe|239;GQ|Equatorial Guinea|240;GA|Gabon|241;CG|Republic of the Congo|242;CD|DR Congo|243;AO|Angola|244;GW|Guinea-Bissau|245;SC|Seychelles|248;SD|Sudan|249;RW|Rwanda|250;ET|Ethiopia|251;SO|Somalia|252;DJ|Djibouti|253;KE|Kenya|254;TZ|Tanzania|255;UG|Uganda|256;BI|Burundi|257;MZ|Mozambique|258;ZM|Zambia|260;MG|Madagascar|261;RE|Reunion|262;ZW|Zimbabwe|263;NA|Namibia|264;MW|Malawi|265;LS|Lesotho|266;BW|Botswana|267;SZ|Eswatini|268;KM|Comoros|269;ZA|South Africa|27;SH|Saint Helena|290;ER|Eritrea|291;AW|Aruba|297;FO|Faroe Islands|298;GL|Greenland|299;
GR|Greece|30;NL|Netherlands|31;BE|Belgium|32;FR|France|33;ES|Spain|34;GI|Gibraltar|350;PT|Portugal|351;LU|Luxembourg|352;IE|Ireland|353;IS|Iceland|354;AL|Albania|355;MT|Malta|356;CY|Cyprus|357;FI|Finland|358;BG|Bulgaria|359;HU|Hungary|36;LT|Lithuania|370;LV|Latvia|371;EE|Estonia|372;MD|Moldova|373;AM|Armenia|374;BY|Belarus|375;AD|Andorra|376;MC|Monaco|377;SM|San Marino|378;UA|Ukraine|380;RS|Serbia|381;ME|Montenegro|382;XK|Kosovo|383;HR|Croatia|385;SI|Slovenia|386;BA|Bosnia and Herzegovina|387;MK|North Macedonia|389;IT|Italy|39;RO|Romania|40;CH|Switzerland|41;CZ|Czechia|420;SK|Slovakia|421;LI|Liechtenstein|423;AT|Austria|43;GB|United Kingdom|44;GG|Guernsey|44;JE|Jersey|44;IM|Isle of Man|44;DK|Denmark|45;SE|Sweden|46;NO|Norway|47;PL|Poland|48;DE|Germany|49;
FK|Falkland Islands|500;BZ|Belize|501;GT|Guatemala|502;SV|El Salvador|503;HN|Honduras|504;NI|Nicaragua|505;CR|Costa Rica|506;PA|Panama|507;PM|Saint Pierre and Miquelon|508;HT|Haiti|509;PE|Peru|51;MX|Mexico|52;CU|Cuba|53;AR|Argentina|54;BR|Brazil|55;CL|Chile|56;CO|Colombia|57;VE|Venezuela|58;GP|Guadeloupe|590;BO|Bolivia|591;GY|Guyana|592;EC|Ecuador|593;GF|French Guiana|594;PY|Paraguay|595;MQ|Martinique|596;SR|Suriname|597;UY|Uruguay|598;CW|Curacao|599;
MY|Malaysia|60;AU|Australia|61;ID|Indonesia|62;PH|Philippines|63;NZ|New Zealand|64;SG|Singapore|65;TH|Thailand|66;TL|Timor-Leste|670;BN|Brunei|673;NR|Nauru|674;PG|Papua New Guinea|675;TO|Tonga|676;SB|Solomon Islands|677;VU|Vanuatu|678;FJ|Fiji|679;PW|Palau|680;WF|Wallis and Futuna|681;CK|Cook Islands|682;WS|Samoa|685;KI|Kiribati|686;NC|New Caledonia|687;TV|Tuvalu|688;PF|French Polynesia|689;FM|Micronesia|691;MH|Marshall Islands|692;
JP|Japan|81;KR|South Korea|82;VN|Vietnam|84;KP|North Korea|850;HK|Hong Kong|852;MO|Macau|853;KH|Cambodia|855;LA|Laos|856;CN|China|86;BD|Bangladesh|880;TW|Taiwan|886;
TR|Turkey|90;IN|India|91;PK|Pakistan|92;AF|Afghanistan|93;LK|Sri Lanka|94;MM|Myanmar|95;MV|Maldives|960;LB|Lebanon|961;JO|Jordan|962;SY|Syria|963;IQ|Iraq|964;KW|Kuwait|965;SA|Saudi Arabia|966;YE|Yemen|967;OM|Oman|968;PS|Palestine|970;AE|United Arab Emirates|971;IL|Israel|972;BH|Bahrain|973;QA|Qatar|974;BT|Bhutan|975;MN|Mongolia|976;NP|Nepal|977;IR|Iran|98;TJ|Tajikistan|992;TM|Turkmenistan|993;AZ|Azerbaijan|994;GE|Georgia|995;KG|Kyrgyzstan|996;UZ|Uzbekistan|998`;

const COUNTRIES = COUNTRY_TABLE.replace(/\n/g, '').split(';').filter(Boolean).map((r) => { const [iso, name, cc] = r.split('|'); return { iso, name, cc }; });
const BY_ISO = new Map(COUNTRIES.map((c) => [c.iso, c]));
const BY_CC = new Map();
for (const c of COUNTRIES) { if (!BY_CC.has(c.cc)) BY_CC.set(c.cc, []); BY_CC.get(c.cc).push(c.iso); }

// Non-geographic and shared services (not countries). Recognised so they are not mistaken for invalid country codes.
const SPECIAL_CC = { 800: 'International freephone service', 808: 'International shared cost service', 870: 'Inmarsat satellite service', 878: 'Universal personal telecommunications', 881: 'Global mobile satellite system', 882: 'International networks', 883: 'International networks', 888: 'Telecommunications for disaster relief', 979: 'International premium rate service' };

// National significant number (NSN, digits after the country code, without the trunk prefix) rules.
// len: [min,max]. Regexes are tested against the NSN. mnp: number portability exists (true), does not (false), or is not recorded (undefined).
const R = (len, o = {}) => ({ len, trunk: '0', ...o });
const NANP_RULE = { len: [10, 10], trunk: '1', shape: /^[2-9]\d{2}[2-9]\d{6}$/, tollfree: /^(800|833|844|855|866|877|888)/, premium: /^900/, mixed: true, mnp: true };
const RULES = {
  US: NANP_RULE, CA: NANP_RULE,
  GB: R([9, 10], { mobile: /^7[1-57-9]\d{8}$/, fixed: /^([12]\d{8,9}|3\d{9})$/, tollfree: /^80[08]\d{6,7}$/, premium: /^9\d{9}$/, mnp: true }),
  DE: R([5, 13], { mobile: /^1[5-7]\d{8,9}$/, fixed: /^[2-9]\d{4,12}$/, tollfree: /^800\d{7,10}$/, mnp: true }),
  FR: R([9, 9], { mobile: /^[67]\d{8}$/, fixed: /^[1-5]\d{8}$/, voip: /^9\d{8}$/, tollfree: /^80[0-5]\d{6}$/, premium: /^89\d{7}$/, mnp: true }),
  ES: R([9, 9], { mobile: /^[67]\d{8}$/, fixed: /^[89]\d{8}$/, trunk: '', mnp: true }),
  IT: R([6, 11], { mobile: /^3\d{8,9}$/, fixed: /^0\d{5,10}$/, trunk: '', mnp: true }),
  NL: R([9, 9], { mobile: /^6\d{8}$/, fixed: /^[1-5789]\d{8}$/, mnp: true }),
  BE: R([8, 9], { mobile: /^4\d{8}$/, fixed: /^[1-9]\d{7,8}$/, mnp: true }),
  CH: R([9, 9], { mobile: /^7[5-9]\d{7}$/, fixed: /^[2-6]\d{8}$/, mnp: true }),
  AT: R([4, 13], { mobile: /^6\d{8,12}$/, fixed: /^[1-5789]\d{3,12}$/, mnp: true }),
  SE: R([7, 13], { mobile: /^7[02369]\d{7}$/, fixed: /^[1-689]\d{6,11}$/, mnp: true }),
  NO: R([8, 8], { mobile: /^[49]\d{7}$/, fixed: /^[2378]\d{7}$/, trunk: '', mnp: true }),
  DK: R([8, 8], { mixed: true, trunk: '', mnp: true }),
  PT: R([9, 9], { mobile: /^9[1236]\d{7}$/, fixed: /^2\d{8}$/, trunk: '', mnp: true }),
  IE: R([7, 11], { mobile: /^8[3-9]\d{7}$/, fixed: /^[1-7]\d{7,8}$/, mnp: true }),
  GR: R([10, 10], { mobile: /^69\d{8}$/, fixed: /^2\d{9}$/, trunk: '', mnp: true }),
  PL: R([9, 9], { mixed: true, trunk: '', mnp: true }),
  UA: R([9, 9], { mobile: /^(39|50|6[3678]|9[1-9])\d{7}$/, fixed: /^[3-6]\d{8}$/ }),
  RU: R([10, 10], { mobile: /^9\d{9}$/, fixed: /^[348]\d{9}$/, trunk: '8', mnp: true }),
  KZ: R([10, 10], { mobile: /^7\d{9}$/, fixed: /^[67]\d{9}$/, trunk: '8' }),
  TR: R([10, 10], { mobile: /^5\d{9}$/, fixed: /^[2-4]\d{9}$/, tollfree: /^800\d{7}$/, mnp: true }),
  IN: R([10, 10], { mobile: /^[6-9]\d{9}$/, fixed: /^[1-5]\d{9}$/, mnp: true }),
  BD: R([8, 10], { mobile: /^1[3-9]\d{8}$/, fixed: /^[2-9]\d{7,9}$/ }),
  PK: R([9, 10], { mobile: /^3\d{9}$/, fixed: /^[2-9]\d{7,9}$/, mnp: true }),
  LK: R([9, 9], { mobile: /^7\d{8}$/, fixed: /^[1-689]\d{8}$/ }),
  NP: R([8, 10], { mobile: /^9[78]\d{8}$/, fixed: /^[1-9]\d{7}$/ }),
  CN: R([10, 11], { mobile: /^1[3-9]\d{9}$/, fixed: /^[2-9]\d{8,10}$/ }),
  JP: R([9, 10], { mobile: /^[789]0\d{8}$/, fixed: /^[1-9]\d{8}$/, mnp: true }),
  KR: R([8, 10], { mobile: /^1[016-9]\d{7,8}$/, fixed: /^[2-6]\d{7,9}$/, mnp: true }),
  HK: R([8, 8], { mobile: /^[5-69]\d{7}$/, fixed: /^[23]\d{7}$/, trunk: '', mnp: true }),
  TW: R([8, 9], { mobile: /^9\d{8}$/, fixed: /^[2-8]\d{7,8}$/ }),
  SG: R([8, 8], { mobile: /^[89]\d{7}$/, fixed: /^6\d{7}$/, trunk: '', mnp: true }),
  MY: R([8, 10], { mobile: /^1\d{8,9}$/, fixed: /^[3-9]\d{7,8}$/, mnp: true }),
  ID: R([8, 12], { mobile: /^8\d{8,11}$/, fixed: /^[2-7]\d{6,9}$/ }),
  PH: R([9, 10], { mobile: /^9\d{9}$/, fixed: /^[2-8]\d{7,9}$/ }),
  TH: R([8, 9], { mobile: /^[689]\d{8}$/, fixed: /^[2-5]\d{7,8}$/, mnp: true }),
  VN: R([9, 10], { mobile: /^[35789]\d{8}$/, fixed: /^2\d{9}$/ }),
  AU: R([9, 10], { mobile: /^4\d{8}$/, fixed: /^[2378]\d{8}$/, tollfree: /^1800\d{6}$/, mnp: true }),
  NZ: R([8, 10], { mobile: /^2[1-9]\d{6,8}$/, fixed: /^[3-479]\d{7}$/, mnp: true }),
  SA: R([8, 9], { mobile: /^5\d{8}$/, fixed: /^1\d{7,8}$/ }),
  AE: R([8, 9], { mobile: /^5\d{8}$/, fixed: /^[2-4679]\d{7}$/ }),
  IL: R([8, 9], { mobile: /^5\d{8}$/, fixed: /^[2-489]\d{7}$/, mnp: true }),
  IR: R([10, 10], { mobile: /^9\d{9}$/, fixed: /^[1-8]\d{9}$/ }),
  IQ: R([8, 10], { mobile: /^7\d{9}$/ }),
  EG: R([8, 10], { mobile: /^1[0125]\d{8}$/, fixed: /^[2-9]\d{7,8}$/ }),
  MA: R([9, 9], { mobile: /^[67]\d{8}$/, fixed: /^5\d{8}$/ }),
  DZ: R([8, 9], { mobile: /^[567]\d{8}$/ }),
  NG: R([7, 10], { mobile: /^[789][01]\d{8}$/, fixed: /^[1-6]\d{6,8}$/ }),
  KE: R([9, 9], { mobile: /^[17]\d{8}$/, fixed: /^[2-6]\d{7,8}$/ }),
  ZA: R([9, 9], { mobile: /^[67]\d{8}$/, fixed: /^[1-5]\d{8}$/, mnp: true }),
  BR: R([10, 11], { mobile: /^[1-9]{2}9\d{8}$/, fixed: /^[1-9]{2}[2-5]\d{7}$/, mnp: true }),
  MX: R([10, 10], { mixed: true, mnp: true }),
  CO: R([8, 10], { mobile: /^3\d{9}$/, fixed: /^[1-8]\d{7}$/, mnp: true }),
  CL: R([9, 9], { mobile: /^9\d{8}$/, fixed: /^[2-5]\d{8}$/, trunk: '', mnp: true }),
  PE: R([8, 9], { mobile: /^9\d{8}$/, fixed: /^[1-8]\d{7,8}$/ }),
  AR: R([10, 11], { trunk: '0' }),
};

// Original mobile allocations. Where portability exists the current carrier may differ.
const BD_MOBILE = { 3: 'Grameenphone', 4: 'Banglalink', 5: 'Teletalk', 6: 'Robi (formerly Airtel)', 7: 'Grameenphone', 8: 'Robi', 9: 'Banglalink' };
const PK_MOBILE = { 30: 'Jazz', 31: 'Zong', 32: 'Jazz', 33: 'Ufone', 34: 'Telenor' };
const carrierHint = (iso, nsn) => {
  if (iso === 'BD' && /^1[3-9]/.test(nsn)) return BD_MOBILE[nsn[1]] || null;
  if (iso === 'PK' && /^3\d/.test(nsn)) return PK_MOBILE[nsn.slice(0, 2)] || null;
  return null;
};

// North American Numbering Plan area codes (original assignment; not the holder's present location).
const area = (s) => { const m = new Map(); for (const part of s.replace(/\n/g, '').split(';')) { const [reg, ...codes] = part.trim().split(/\s+/); for (const c of codes) m.set(c, reg); } return m; };
const US_AREAS = area(`AL 205 251 256 334 938;AK 907;AZ 480 520 602 623 928;AR 479 501 870;CA 209 213 279 310 323 341 408 415 424 442 510 530 559 562 619 626 628 650 657 661 669 707 714 747 760 805 818 820 831 858 909 916 925 949 951;CO 303 719 720 970 983;CT 203 475 860 959;DE 302;DC 202 771;FL 239 305 321 352 386 407 561 727 754 772 786 813 850 863 904 941 954;GA 229 404 470 478 678 706 762 770 912;HI 808;ID 208 986;IL 217 224 309 312 331 464 618 630 708 773 779 815 847 872;IN 219 260 317 463 574 765 812 930;IA 319 515 563 641 712;KS 316 620 785 913;KY 270 364 502 606 859;LA 225 318 337 504 985;ME 207;MD 240 301 410 443 667;MA 339 351 413 508 617 774 781 857 978;MI 231 248 269 313 517 586 616 734 810 906 947 989;MN 218 320 507 612 651 763 952;MS 228 601 662 769;MO 314 417 573 636 660 816;MT 406;NE 308 402 531;NV 702 725 775;NH 603;NJ 201 551 609 640 732 848 856 862 908 973;NM 505 575;NY 212 315 332 347 516 518 585 607 631 646 680 716 718 838 845 914 917 929 934;NC 252 336 704 743 828 910 919 980 984;ND 701;OH 216 220 234 330 380 419 440 513 567 614 740 937;OK 405 539 580 918;OR 458 503 541 971;PA 215 267 272 412 445 484 570 610 717 724 814 835 878;RI 401;SC 803 839 843 854 864;SD 605;TN 423 615 629 731 865 901 931;TX 210 214 254 281 325 346 361 409 430 432 469 512 682 713 726 737 806 817 830 832 903 915 936 940 956 972 979;UT 385 435 801;VT 802;VA 276 434 540 571 703 757 804;WA 206 253 360 425 509 564;WV 304 681;WI 262 414 534 608 715 920;WY 307`);
const CA_AREAS = area(`AB 368 403 587 780 825;BC 236 250 257 604 672 778;MB 204 431 584;NB 428 506;NL 709 879;NS/PE 782 902;NT/NU/YT 867;ON 226 249 289 343 365 382 416 437 519 548 613 647 683 705 742 807 905;QC 263 354 367 418 438 450 468 514 579 581 819 873;SK 306 474 639`);
const OTHER_NANP = { 268: 'AG', 264: 'AI', 684: 'AS', 246: 'BB', 441: 'BM', 242: 'BS', 767: 'DM', 809: 'DO', 829: 'DO', 849: 'DO', 473: 'GD', 671: 'GU', 658: 'JM', 876: 'JM', 869: 'KN', 345: 'KY', 758: 'LC', 670: 'MP', 664: 'MS', 787: 'PR', 939: 'PR', 721: 'SX', 649: 'TC', 868: 'TT', 784: 'VC', 284: 'VG', 340: 'VI' };
const nanpArea = (ac) => {
  if (US_AREAS.has(ac)) return { iso: 'US', region: `${US_AREAS.get(ac)} (United States)` };
  if (CA_AREAS.has(ac)) return { iso: 'CA', region: `${CA_AREAS.get(ac)} (Canada)` };
  if (OTHER_NANP[ac]) { const c = BY_ISO.get(OTHER_NANP[ac]); return { iso: c.iso, region: c.name }; }
  return null;
};

module.exports = { COUNTRIES, BY_ISO, BY_CC, SPECIAL_CC, RULES, carrierHint, nanpArea };
