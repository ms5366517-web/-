import { ProductCategory } from '../types/pharmacy';

export interface SeedProductInput {
  id: string;
  barcode: string;
  nameAr: string;
  nameEn: string;
  activeIngredient: string;
  dosageForm: string;
  category: ProductCategory;
  priceKwd: number;
  stockQty: number;
  requiresPrescription: boolean;
  requiresFridge: boolean;
  isFavorite: boolean;
  imageUrl: string;
  discountPriceKwd?: number | null;
  discountStartIso?: string | null;
  discountEndIso?: string | null;
}

const now = Date.now();
const offerStart = new Date(now - 3600 * 1000).toISOString();
const offerEnd = new Date(now + 7 * 24 * 3600 * 1000).toISOString();

export const INITIAL_PHARMACY_CATALOG: SeedProductInput[] = [
  {
    id: 'prod_panadol_extra',
    barcode: '6281001001011',
    nameAr: 'بنادول إكسترا 500 ملغ (24 قرص)',
    nameEn: 'Panadol Extra 500mg Tablets',
    activeIngredient: 'Paracetamol + Caffeine',
    dosageForm: 'أقراص',
    category: 'medicines',
    priceKwd: 1.45,
    stockQty: 42,
    requiresPrescription: false,
    requiresFridge: false,
    isFavorite: true,
    imageUrl: '',
  },
  {
    id: 'prod_adol_extra',
    barcode: '6281001001028',
    nameAr: 'أدول إكسترا 500 ملغ (بديل محلي)',
    nameEn: 'Adol Extra 500mg Tablets',
    activeIngredient: 'Paracetamol + Caffeine',
    dosageForm: 'أقراص',
    category: 'medicines',
    priceKwd: 0.95,
    stockQty: 28,
    requiresPrescription: false,
    requiresFridge: false,
    isFavorite: false,
    imageUrl: '',
    discountPriceKwd: 0.75,
    discountStartIso: offerStart,
    discountEndIso: offerEnd,
  },
  {
    id: 'prod_augmentin_1g',
    barcode: '6281002002019',
    nameAr: 'أوغمنتين 1 غرام مضاد حيوي (14 قرص)',
    nameEn: 'Augmentin 1g Film-Coated Tablets',
    activeIngredient: 'Amoxicillin + Clavulanic Acid',
    dosageForm: 'أقراص',
    category: 'medicines',
    priceKwd: 4.85,
    stockQty: 4,
    requiresPrescription: true,
    requiresFridge: false,
    isFavorite: true,
    imageUrl: '',
  },
  {
    id: 'prod_megamox_1g',
    barcode: '6281002002026',
    nameAr: 'ميغاموكس 1 غرام مضاد حيوي (بديل)',
    nameEn: 'Megamox 1g Tablets',
    activeIngredient: 'Amoxicillin + Clavulanic Acid',
    dosageForm: 'أقراص',
    category: 'medicines',
    priceKwd: 3.4,
    stockQty: 19,
    requiresPrescription: true,
    requiresFridge: false,
    isFavorite: false,
    imageUrl: '',
  },
  {
    id: 'prod_vitd3_5000',
    barcode: '6281003003016',
    nameAr: 'فيتامين د3 5000 وحدة دولية (60 كبسولة)',
    nameEn: 'Vitamin D3 5000 IU Softgels',
    activeIngredient: 'Cholecalciferol',
    dosageForm: 'كبسولات',
    category: 'vitamins',
    priceKwd: 6.25,
    stockQty: 24,
    requiresPrescription: false,
    requiresFridge: false,
    isFavorite: true,
    imageUrl: '',
    discountPriceKwd: 4.95,
    discountStartIso: offerStart,
    discountEndIso: offerEnd,
  },
  {
    id: 'prod_cerave_cream',
    barcode: '6281004004013',
    nameAr: 'كريم سيرافي المرطب للبشرة الجافة والحساسة (50 مل)',
    nameEn: 'CeraVe Moisturising Cream 50ml',
    activeIngredient: 'Ceramides + Hyaluronic Acid',
    dosageForm: 'كريم',
    category: 'skincare',
    priceKwd: 7.9,
    stockQty: 15,
    requiresPrescription: false,
    requiresFridge: false,
    isFavorite: true,
    imageUrl: '',
    discountPriceKwd: 6.45,
    discountStartIso: offerStart,
    discountEndIso: offerEnd,
  },
  {
    id: 'prod_lantus_pen',
    barcode: '6281005005010',
    nameAr: 'أقلام أنسولين لانتوس جلارجين 100 وحدة/مل (5 أقلام)',
    nameEn: 'Lantus Insulin Glargine 100 U/mL Pre-filled Pens',
    activeIngredient: 'Insulin Glargine',
    dosageForm: 'حقن قلمية',
    category: 'medicines',
    priceKwd: 18.75,
    stockQty: 11,
    requiresPrescription: true,
    requiresFridge: true,
    isFavorite: true,
    imageUrl: '',
  },
  {
    id: 'prod_ventolin_inhaler',
    barcode: '6281006006017',
    nameAr: 'فنتولين بخاخ موسع للشعب الهوائية 100 مكغ',
    nameEn: 'Ventolin Salbutamol 100mcg Inhaler MDI',
    activeIngredient: 'Salbutamol Sulfate',
    dosageForm: 'بخاخ',
    category: 'medicines',
    priceKwd: 2.35,
    stockQty: 31,
    requiresPrescription: true,
    requiresFridge: false,
    isFavorite: false,
    imageUrl: '',
  },
  {
    id: 'prod_glucophage_1000',
    barcode: '6281007007014',
    nameAr: 'جلوكوفاج 1000 ملغ منظم سكر (30 قرص)',
    nameEn: 'Glucophage 1000mg Tablets',
    activeIngredient: 'Metformin Hydrochloride',
    dosageForm: 'أقراص',
    category: 'medicines',
    priceKwd: 2.6,
    stockQty: 0,
    requiresPrescription: true,
    requiresFridge: false,
    isFavorite: false,
    imageUrl: '',
  },
  {
    id: 'prod_dialon_1000',
    barcode: '6281007007021',
    nameAr: 'ديالون 1000 ملغ منظم سكر (بديل متوفر)',
    nameEn: 'Dialon 1000mg Tablets',
    activeIngredient: 'Metformin Hydrochloride',
    dosageForm: 'أقراص',
    category: 'medicines',
    priceKwd: 1.85,
    stockQty: 26,
    requiresPrescription: true,
    requiresFridge: false,
    isFavorite: false,
    imageUrl: '',
  },
];
