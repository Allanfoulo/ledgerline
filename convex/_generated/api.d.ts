/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as adminAuth from "../adminAuth.js";
import type * as aiCalibration from "../aiCalibration.js";
import type * as aiReviewSummaries from "../aiReviewSummaries.js";
import type * as aiReviewSummaryValidators from "../aiReviewSummaryValidators.js";
import type * as auth from "../auth.js";
import type * as backtests from "../backtests.js";
import type * as blindReplayDrills from "../blindReplayDrills.js";
import type * as blindReplayValidators from "../blindReplayValidators.js";
import type * as chartAnalysisProviders from "../chartAnalysisProviders.js";
import type * as connector from "../connector.js";
import type * as executionPlans from "../executionPlans.js";
import type * as http from "../http.js";
import type * as identity from "../identity.js";
import type * as journal from "../journal.js";
import type * as notes from "../notes.js";
import type * as passwordRecovery from "../passwordRecovery.js";
import type * as planImages from "../planImages.js";
import type * as planValidators from "../planValidators.js";
import type * as postTradeReviews from "../postTradeReviews.js";
import type * as postTradeValidators from "../postTradeValidators.js";
import type * as printReviews from "../printReviews.js";
import type * as prints from "../prints.js";
import type * as providerKeys from "../providerKeys.js";
import type * as r2Storage from "../r2Storage.js";
import type * as reviewSummaryProviders from "../reviewSummaryProviders.js";
import type * as samplePrices from "../samplePrices.js";
import type * as secrets from "../secrets.js";
import type * as strategies from "../strategies.js";
import type * as strategyValidators from "../strategyValidators.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  adminAuth: typeof adminAuth;
  aiCalibration: typeof aiCalibration;
  aiReviewSummaries: typeof aiReviewSummaries;
  aiReviewSummaryValidators: typeof aiReviewSummaryValidators;
  auth: typeof auth;
  backtests: typeof backtests;
  blindReplayDrills: typeof blindReplayDrills;
  blindReplayValidators: typeof blindReplayValidators;
  chartAnalysisProviders: typeof chartAnalysisProviders;
  connector: typeof connector;
  executionPlans: typeof executionPlans;
  http: typeof http;
  identity: typeof identity;
  journal: typeof journal;
  notes: typeof notes;
  passwordRecovery: typeof passwordRecovery;
  planImages: typeof planImages;
  planValidators: typeof planValidators;
  postTradeReviews: typeof postTradeReviews;
  postTradeValidators: typeof postTradeValidators;
  printReviews: typeof printReviews;
  prints: typeof prints;
  providerKeys: typeof providerKeys;
  r2Storage: typeof r2Storage;
  reviewSummaryProviders: typeof reviewSummaryProviders;
  samplePrices: typeof samplePrices;
  secrets: typeof secrets;
  strategies: typeof strategies;
  strategyValidators: typeof strategyValidators;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
