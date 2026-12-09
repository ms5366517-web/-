import { Timestamp } from 'firebase/firestore';

export type UserRole = 'owner' | 'staff';

export type ProductCategory = 'medicines' | 'skincare' | 'vitamins' | 'other';

export type DispensingType = 'otc' | 'prescription' | 'controlled';

export type QuickFilterKey =
  | 'all'
  | 'otc'
  | 'prescription'
  | 'controlled'
  | 'fridge'
  | 'offers'
  | 'medicines'
  | 'skincare'
  | 'vitamins'
  | 'other';

export type SidebarTabKey =
  | 'search'
  | 'favorites'
  | 'orders'
  | 'price_editor'
  | 'excel'
  | 'admin';

export type ThemeAccentKey = 'emerald' | 'teal' | 'blue' | 'indigo';

export type CardDensity = 'comfortable' | 'compact';

export interface StaffPermissions {
  canUseAi: boolean;
  canEditPrices: boolean;
  canAddProducts: boolean;
  canDeleteProducts: boolean;
  canManageExcel: boolean;
  canReviewPrescriptions: boolean;
  canManageOffers: boolean;
  canViewOrders: boolean;
  canViewActivityLogs: boolean;
}

export const DEFAULT_STAFF_PERMISSIONS: StaffPermissions = {
  canUseAi: true,
  canEditPrices: false,
  canAddProducts: false,
  canDeleteProducts: false,
  canManageExcel: false,
  canReviewPrescriptions: false,
  canManageOffers: false,
  canViewOrders: true,
  canViewActivityLogs: false,
};

export const OWNER_PERMISSIONS: StaffPermissions = {
  canUseAi: true,
  canEditPrices: true,
  canAddProducts: true,
  canDeleteProducts: true,
  canManageExcel: true,
  canReviewPrescriptions: true,
  canManageOffers: true,
  canViewOrders: true,
  canViewActivityLogs: true,
};

export interface PharmacySettings {
  appName: string;
  subtitle: string;
  themeAccent: ThemeAccentKey;
  cardDensity: CardDensity;
  updatedBy?: string;
  updatedAt?: Timestamp;
}

export const DEFAULT_PHARMACY_SETTINGS: PharmacySettings = {
  appName: 'صيدليتي — إدارة الصيدلية',
  subtitle: 'نظام إدارة الصيدلية والمتجر الإلكتروني السحابي',
  themeAccent: 'emerald',
  cardDensity: 'comfortable',
};

export interface UserProfile {
  uid: string;
  displayName: string;
  username: string;
  email: string;
  role: UserRole;
  active: boolean;
  permissions?: StaffPermissions;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface StaffInvite {
  id: string;
  email: string;
  username: string;
  displayName: string;
  role: UserRole;
  active: boolean;
  permissions?: StaffPermissions;
  createdBy: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface Product {
  id: string;
  barcode: string;
  nameAr: string;
  nameEn: string;
  activeIngredient: string;
  dosageForm: string;
  category: ProductCategory;
  dispensingType?: DispensingType;
  priceKwd: number;
  stockQty: number;
  requiresPrescription: boolean;
  requiresFridge: boolean;
  isFavorite: boolean;
  imageUrl: string;
  expiryDate?: string | null;
  discountPriceKwd?: number | null;
  discountStartIso?: string | null;
  discountEndIso?: string | null;
  updatedBy: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface ProductMedia {
  productId: string;
  dataUrl: string;
  mimeType: string;
  source: 'upload' | 'auto' | 'asset';
  updatedBy: string;
  updatedAt?: Timestamp;
}

export type OrderStatus =
  | 'pending_rx_review'
  | 'approved'
  | 'preparing'
  | 'completed'
  | 'rejected';

export interface OrderLineItem {
  productId: string;
  nameAr: string;
  barcode: string;
  quantity: number;
  unitPriceKwd: number;
  dispensingType: DispensingType;
  requiresFridge: boolean;
}

export interface PharmacyOrder {
  id: string;
  orderNumber: string;
  customerName: string;
  customerPhone: string;
  deliveryAddress: string;
  notes: string;
  items: OrderLineItem[];
  totalKwd: number;
  hasPrescription: boolean;
  hasControlled: boolean;
  hasFridge: boolean;
  prescriptionRef: string;
  status: OrderStatus;
  reviewNote?: string;
  createdByUid: string;
  createdByName: string;
  reviewedByName?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface AppNotification {
  id: string;
  title: string;
  body: string;
  kind: 'order' | 'rx_review' | 'system' | 'stock';
  orderId?: string;
  isRead: boolean;
  createdByUid: string;
  createdAt?: Timestamp;
}

export type ActivityActionType =
  | 'login'
  | 'product_add'
  | 'product_edit'
  | 'product_delete'
  | 'excel_prices'
  | 'excel_discounts'
  | 'ai_box_scan'
  | 'ai_rx_scan'
  | 'order_logged'
  | 'rx_reviewed'
  | 'staff_update'
  | 'settings_update';

export interface ActivityLog {
  id: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  actionType: ActivityActionType;
  summary: string;
  createdAt?: Timestamp;
}

export interface BasketItem {
  product: Product;
  quantity: number;
}

export interface BoxScanResult {
  detectedNameEn: string;
  detectedNameAr: string;
  activeIngredient: string;
  dosageStrength: string;
  dosageForm: string;
  barcode: string;
  confidence: number;
  notes: string;
}

export interface PrescriptionItemResult {
  rawText: string;
  medicationNameEn: string;
  medicationNameAr: string;
  activeIngredient: string;
  dosageStrength: string;
  dosageForm: string;
  frequency: string;
  confidencePercent: number;
  dispensingType?: DispensingType;
  requiresFridge?: boolean;
  possibleAlternatives: string[];
}

export interface PrescriptionAnalysisResult {
  isHandwritten: boolean;
  isMohPrescription?: boolean;
  overallClarityPercent: number;
  doctorNotes: string;
  items: PrescriptionItemResult[];
}

export interface ProductCostEntry {
  productId: string;
  costPriceKwd: number;
  updatedBy?: string;
  updatedAt?: Timestamp;
}

export interface ExcelColumnMapping {
  nameAr: string;
  nameEn: string;
  activeIngredient: string;
  barcode: string;
  costPriceKwd: string;
  priceKwd: string;
  stockQty: string;
  expiryDate: string;
  dosageForm: string;
  category: string;
  dispensing: string;
  requiresFridge: string;
  imageUrl: string;
}

export interface AiDrugClassification {
  index: number;
  dispensingType: DispensingType;
  requiresFridge: boolean;
  category: ProductCategory;
  reasonAr: string;
}
