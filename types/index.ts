import { Timestamp } from "firebase/firestore";

export interface User {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
  wingId?: string;
  wingIds?: string[];
  profile: UserProfile;
  fcmToken?: string;
  timezone?: string;
  /**
   * Set once the user picks "continue in view-only mode" on the expired-
   * trial paywall — persisted (not just sessionStorage) so the free-forever
   * tier promised on the pricing page (QA-11, 2026-09) doesn't re-nag with
   * the same paywall interstitial every single app launch.
   */
  viewOnlyAck?: boolean;
  subscription?: Subscription;
  /** "business" unlocks the coach management dashboard. Defaults to personal. */
  accountType?: "personal" | "business";
  /** Coach (business) subscription state — present on business accounts. */
  coach?: CoachAccount;
  /**
   * A paid plan the coach started checking out but hasn't completed yet.
   * Kept separate from `coach` so an abandoned PayPal checkout never overwrites
   * the live (e.g. free-trial) plan. Promoted to `coach` only once PayPal confirms.
   */
  coachCheckout?: { plan: CoachPlan; maxClients: number | null; paypalSubscriptionId: string };
  /** Granted to a coach's client; full access while the coach's plan is active. */
  coachAccess?: { coachId: string; wingId: string; active: boolean };
  /**
   * Book-mode entitlement (companion app for "One Habit at a Time").
   * `grantedBy` is set when this account is riding along on an inviter's
   * book-premium subscription (up to 2 riders per inviter) rather than
   * having redeemed the code itself — revoked when the inviter's sub ends.
   */
  bookAccess?: { active: boolean; redeemedAt: string; grantedBy?: string };
  /**
   * Per-habit progress for book mode, keyed by habit id (see lib/book/habits.ts).
   * A map rather than an array so a single habit's installedAt can be set
   * with a plain dot-notation Firestore update, not a read-modify-write.
   */
  habitProgress?: Record<string, { startedAt: string; installedAt?: string }>;
  /**
   * Overrides createdAt as the trial clock start. Defaults to createdAt.
   * Set to "now" when a coach stops paying, so the client's 21-day trial begins then.
   */
  trialStartsAt?: string;
  trophies?: Trophy[];
  /**
   * Per-category push notification preferences. Missing/undefined = opted in
   * (all senders treat only an explicit `false` as "off").
   */
  notificationPrefs?: NotificationPrefs;
  createdAt: Timestamp;
}

export interface NotificationPrefs {
  /** Dietitians: the daily morning summary push (coach-digest cron). */
  coachDigest?: boolean;
  /** Daily check-in reminder (nudge cron). */
  reminders?: boolean;
  /** Someone posted to the wing feed. */
  feed?: boolean;
  /** A personal message / encouragement directed at you. */
  personal?: boolean;
  /** A wing member logged a meal. */
  meals?: boolean;
  /**
   * Author uids to NOT receive meal notifications from, even when `meals` is on.
   * Empty/undefined = receive from every member. Lets a user mute noisy members.
   */
  mealsMuted?: string[];
}

export type CoachPlan = "free" | "basic" | "extended" | "unlimited";

export interface CoachAccount {
  plan: CoachPlan;
  /** Max clients allowed by the plan. null = unlimited. */
  maxClients: number | null;
  active: boolean;
  /** Free-trial expiry (ISO). Set only for the free plan; paid plans omit it. */
  expiresAt?: string;
  paypalSubscriptionId?: string;
  cancelPending?: boolean;
  status?: string;
}

export interface UserProfile {
  age: number;
  heightCm: number;
  weightKg: number;
  targetWeightKg: number;
  gender: "male" | "female";
  /** True once the user actually chose a gender (accounts start with a "male" placeholder). */
  genderSet?: boolean;
  activityLevel: "sedentary" | "light" | "moderate" | "active" | "very_active";
  dailyCalorieTarget: number;
  stepsGoal?: number;
}

export interface Wing {
  id: string;
  name: string;
  ownerId: string;
  /** Co-admins (besides the owner) who share management rights. */
  adminIds?: string[];
  memberIds: string[];
  members: WingMember[];
  inviteToken: string;
  createdAt: Timestamp;
  activeChallenge?: Challenge;
}

export interface WingMember {
  uid: string;
  displayName: string;
  photoURL?: string;
  stepsToday?: number;
  /** Only set on a dietitian's own entry, so their clients see "הדיאטן"/"הדיאטנית". Absent = unknown. */
  gender?: "male" | "female";
}

export interface Meal {
  id: string;
  wingId: string;
  userId: string;
  userName: string;
  /** Legacy tokenized URL (pre-2026-12). Never displayed directly; resolved server-side via imagePath. */
  imageURL?: string;
  /** Storage object path (meals/{uid}/{file}); shown only through /api/media/sign. */
  imagePath?: string;
  /** "private" hides the image from wing members (owner and coach only). */
  visibility?: "private";
  analysis: MealAnalysis;
  notes?: string;
  comments?: Encouragement[];
  mealType: "breakfast" | "lunch" | "dinner" | "snack";
  mealTime?: string;   // "HH:mm"
  mealDate?: string;   // "yyyy-MM-dd" — explicit date, falls back to createdAt date
  reactions?: Reaction[];
  createdAt: Timestamp;
}

export interface MealAnalysis {
  description: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number;
  items: FoodItem[];
  healthScore: number;
  tips?: string;
  containsVegetables?: boolean;
  /** Set when the user has a published menu from their dietitian: how this meal fits it. */
  menuMatch?: MenuMatch;
}

export interface MenuMatch {
  /** The menu meal this was matched to (e.g. "ארוחת צהריים"), if any. */
  slot?: string;
  status: "match" | "partial" | "off" | "unknown";
  /** 0-100, shown to the client and the dietitian. */
  score: number;
  note: string;
}

export interface FoodItem {
  name: string;
  estimatedGrams: number;
  calories: number;
}

export interface Encouragement {
  authorId: string;
  authorName: string;
  text: string;
  createdAt: number;
  reactions?: Reaction[];
}

export type ReactionType = "heart" | "flame" | "sparkles" | "trophy";

export interface Reaction {
  userId: string;
  userName: string;
  type: ReactionType;
  createdAt: number;
}

export interface PromptResponse {
  userId: string;
  userName: string;
  text: string;
  createdAt: number;
}

export interface DailyPrompt {
  id: string;
  wingId: string;
  date: string;            // "yyyy-MM-dd"
  question: string;        // Localized question shown to wing
  questionId: number;      // Index into the curated list, for reproducibility
  responses?: PromptResponse[];
  reactions?: Reaction[];
  createdAt: Timestamp;
}

export interface WingPost {
  id: string;
  wingId: string;
  userId: string;
  userName: string;
  userPhotoURL?: string;
  text?: string;              // Optional text content (one of text/image required)
  imageURL?: string;          // Legacy tokenized URL (not displayed)
  imagePath?: string;         // Storage path; shown only via /api/media/sign
  visibility?: "private";
  reactions?: Reaction[];
  comments?: Encouragement[];
  createdAt: Timestamp;
}

export interface Workout {
  done: boolean;
  type?: string;
  intensity?: "light" | "moderate" | "intense";
  durationMinutes?: number;
  /** Distance in km for distance sports (swimming stored as km too). Optional. */
  distanceKm?: number;
  description?: string;
  caloriesBurned?: number;
}

export interface DailyCheckin {
  id: string;
  wingId: string;
  userId: string;
  userName: string;
  date: string;
  waterGlasses: number;
  vegetablesServings: number;
  /** Absent = not reported. Was non-optional with checkin/page.tsx defaulting
   *  the picker to 3 and always sending it — the AI day-summary then
   *  attributed a mood the user never actually chose (found via QA, 2026-09). */
  mood?: 1 | 2 | 3 | 4 | 5;
  notes?: string;
  steps?: number;
  workout?: Workout;
  workouts?: Workout[];
  /** @deprecated S-13: no longer written. Legacy docs may still hold it; never read or display it. */
  weightKg?: number;
  encouragements?: Encouragement[];
  reactions?: Reaction[];
  daySummary?: { summary: string; insights: string[]; tip: string };
  eatingWindow?: { open: string; close: string; durationHours: number };
  createdAt: Timestamp;
}

export interface WeightLog {
  id: string;
  userId: string;
  userName: string;
  date: string;
  weightKg: number;
  createdAt: Timestamp;
}

export interface StepsEntry {
  id: string;
  wingId: string;
  userId: string;
  userName: string;
  date: string;
  steps: number;
  createdAt: Timestamp;
}

export interface Challenge {
  id: string;
  wingId: string;
  title: string;
  description: string;
  // "calories" is legacy (no longer offered on creation); "other" is a free-form
  // manual challenge in any domain the admin chooses.
  type: "steps" | "no_sugar" | "water" | "vegetables" | "calories" | "other";
  /** Custom unit label for "other" challenges (e.g. "ק"מ", "דקות"). */
  unit?: string;
  targetValue: number;   // daily target (per day)
  startDate: string;
  endDate: string;
  progress: Record<string, number>; // userId → cumulative value (manual for no_sugar/other)
  status?: "active" | "finished";
  winners?: string[]; // [gold_uid, silver_uid, bronze_uid]
  createdAt: Timestamp;
}

export interface Trophy {
  challengeId: string;
  challengeTitle: string;
  challengeType: Challenge["type"];
  medal: "gold" | "silver" | "bronze";
  endDate: string;
  wingId: string;
}

export interface AISummary {
  id: string;
  wingId: string;
  type: "daily" | "weekly";
  date: string;
  content: string;
  highlights: string[];
  motivationMessages: Record<string, string>;
  createdAt: Timestamp;
}

export interface NutritionTotals {
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  fiber: number;
}

export type SubscriptionProvider = "paddle" | "paypal" | "apple" | "google" | "grandfathered";

export interface Subscription {
  plan: "free" | "premium" | "grandfathered";
  provider?: SubscriptionProvider;
  status?: string;
  currency?: string;
  expiresAt?: Timestamp | string;
  cancelPending?: boolean;
  cancelledAt?: Timestamp | string;
  updatedAt?: Timestamp | string;
  lastPaymentAt?: Timestamp | string;
  paddleCustomerId?: string;
  paddleSubscriptionId?: string;
  paypalSubscriptionId?: string;
  appleOriginalTransactionId?: string;
  appleProductId?: string;
  googleProductId?: string;
  revenuecatAppUserId?: string;
}

export interface DailyUsage {
  mealPhotos: number;
  date: string;
}
