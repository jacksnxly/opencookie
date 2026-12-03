/** A purpose's label and disclosure in one further language. @public */
export interface PolicyPurposeTranslation {
  readonly disclosure: string;
  readonly label: string;
  /** A canonical language tag, such as `en`, `de-AT` or `zh-Hant-TW`. */
  readonly locale: string;
}

/** A category's label in one further language. @public */
export interface PolicyCategoryTranslation {
  readonly label: string;
  /** A canonical language tag, such as `en`, `de-AT` or `zh-Hant-TW`. */
  readonly locale: string;
}

/** @public */
export interface DefinedPolicyPurpose {
  readonly dataCategoryIds: readonly string[];
  readonly dependsOn: readonly string[];
  readonly disclosure: string;
  readonly editorialNote: string;
  readonly id: string;
  readonly label: string;
  readonly operationIds: readonly string[];
  readonly providerIds: readonly string[];
  readonly recipientIds: readonly string[];
  readonly retentionIds: readonly string[];
  /** Present only when the purpose declares at least one translation. */
  readonly translations?: readonly PolicyPurposeTranslation[];
}

/** @public */
export interface DefinedPolicyCategory {
  readonly categoryIds: readonly string[];
  readonly id: string;
  /** Present only when the category declares one. */
  readonly label?: string;
  readonly purposeIds: readonly string[];
  /** Present only when the category declares at least one translation. */
  readonly translations?: readonly PolicyCategoryTranslation[];
}

/** @public */
export interface DefinedPolicyReference {
  readonly id: string;
}

// The only declaration of the brand. The root entry bundles this module and
// every other entry imports it from there, so a `DefinedPolicy` from one entry
// point is accepted by every other.
declare const definedPolicyBrand: unique symbol;

/** @public */
export interface DefinedPolicy {
  readonly [definedPolicyBrand]: true;
  readonly categories: readonly DefinedPolicyCategory[];
  readonly dataCategories: readonly DefinedPolicyReference[];
  readonly operations: readonly DefinedPolicyReference[];
  readonly presentationRootCategoryIds: readonly string[];
  readonly providers: readonly DefinedPolicyReference[];
  readonly purposes: readonly DefinedPolicyPurpose[];
  readonly recipients: readonly DefinedPolicyReference[];
  readonly retentions: readonly DefinedPolicyReference[];
}
