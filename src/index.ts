// Core
export { Resource } from './Resource.js';
export { Panel, DEFAULT_PANEL_FAVICON } from './Panel';
export type { PanelHttpOptions } from './Panel';
export type { UploadMediaOptions, UploadMediaResult } from './panel/mediaUpload';
export type { DriverKind, OrmOptions } from './panel/OrmManager';
export { idProps } from './orm/idProps';
export { sqlDialect, sqlSchema } from './orm/sqlSchema';
export type { SqlDialect, SqlSchema, SqlMigrationContext } from './orm/sqlSchema';
export { BaseResource } from './BaseResource.js';
export type { ResourceClass } from './BaseResource.js';
export type { KratosJsRequest, KratosJsResponse, KratosJsRequestHandler } from './panel/request';

// Database Adapters
export { DataAdapter } from './adapters/database/DataAdapter';
export type { AdapterReadOptions } from './adapters/database/DataAdapter';
export { MikroOrmAdapter } from './adapters/database/MikroOrmAdapter';

// HTTP contract (v2 pluggable HTTP framework support)
// Framework adapters live in their own packages, e.g. @maxal_studio/kratosjs-express.
export { KratosHttpAdapter } from './http/KratosHttpAdapter';
export {
	createReply,
	buildKratosRequest,
	parseByteSize,
	composeHandler,
	contentTypeFor,
	untrustedFileHeaders,
	staticContentType,
	adminFileCacheControl,
	mountCacheControl,
	precompressedSibling,
	resolveStaticFile,
	IMMUTABLE_CACHE_CONTROL,
	NO_CACHE_CONTROL,
	BodyLimitTable,
	compileRoutePath,
	DEFAULT_BODY_LIMIT,
	DEFAULT_UPLOAD_BODY_LIMIT,
	hasAuthCredentials,
	MISSING_CREDENTIALS,
	assertPortableRoutePath,
	adapterErrors,
	isMalformedAddress,
	bodyParserError,
	buildErrorResponse,
	codeForStatus,
	defaultErrorBody,
	describeError,
	missingCredentialsResponse,
	sendError,
	applyServerTimeouts,
	consoleLogger,
	silentLogger,
	childLogger,
	getLogger,
	buildOpenApiDocument,
	rateLimit,
	hitRateLimit,
	isStandardSchema,
	BODY_TOO_LARGE,
	FORM_CONTENT_TYPE,
	classifyRequestBody,
	declaresBodyOver,
	mediaTypeOf,
	parseFormBody,
	readRawBody,
	requestHasBody,
	escapeHtml,
	scriptSafeJson,
	ADMIN_SETTINGS_ELEMENT_ID,
} from './http';
export type {
	BodyRouteMatch,
	RequestBodyKind,
	RouteBodyType,
	AdminClientSettings,
	ClientFilter,
	ErrorFormatter,
	ErrorInfo,
	ErrorResponse,
	ServerOptions,
	KratosLogger,
	OnResponseHook,
	ResponseInfo,
	OpenApiOptions,
	OpenApiRoute,
	RouteRateLimit,
	RouteSchema,
	SchemaRequest,
	StandardSchemaV1,
} from './http';
export type { ResolvedStaticFile } from './http';
export { serializeCookie, serializeClearCookie, parseCookieHeader } from './http/cookies';
export { compileTrustProxy, resolveClientIp, compileAddressList, compileClientFilter } from './http/clientIp';
export { resolveSecurityHeaders, resolveDocumentSecurityHeaders, documentCsp, API_CSP } from './http/securityHeaders';
export type { SecurityHeadersOptions, RouteSecurityHeaders, SecurityHeaderSet } from './http/securityHeaders';
export { MemoryRateLimitStore, withMemoryFallback } from './http/rateLimit';
export type { RateLimitStore, RateLimitEntry, LoginAttemptLimits } from './http/rateLimit';
export type { TrustProxy, TrustProxyFn } from './http/clientIp';
export { AdminSpaService, transformAdminIndexHtml } from './http/adminSpa';
export type { AdminSpaDevServer, ConnectMiddleware } from './http/adminSpa';
export type {
	HttpMethod,
	KratosRequest,
	KratosReply,
	KratosHandler,
	KratosMiddleware,
	KratosRouteHandler,
	KratosRequestInit,
	CookieOptions,
	CorsOptions,
	RouteDefinition,
	StaticMount,
	AdapterInitContext,
	ReplyDriver,
	PublicMetadata,
} from './http/types';

// Views (SSR public pages) + route middleware
export { adminRoute, requireAuth, optionalAuth } from './http/routeMiddleware';
export {
	ViewService,
	viewAuth,
	csrfProtection,
	lazyProp,
	isLazyProp,
	resolveProps,
	encodeFlash,
	decodeFlash,
	describeViewError,
	safeRedirectPath,
	intendedPath,
	VIEW_HEADER,
	VIEW_VERSION_HEADER,
	VIEW_ONLY_HEADER,
	VIEW_EXCEPT_HEADER,
	VIEW_COMPONENT_HEADER,
	VIEW_RESPONSE_HEADER,
	VIEW_LOCATION_HEADER,
	CSRF_HEADER,
	FLASH_COOKIE,
	VIEW_PAGE_ELEMENT_ID,
} from './views';
export type {
	ViewPage,
	LazyProp,
	KratosViewReply,
	KratosViewHandler,
	KratosRouteFn,
	RouteOptions,
	RouteOpenApi,
	ViewReplyOptions,
	AdminRouteConfig,
	ViewsConfig,
	HtmlLangOption,
	ResolvedViewsConfig,
	ViewShareFn,
	ViewRenderFn,
	ViewRenderResult,
	ViewErrorInfo,
	ErrorViewHandler,
} from './views';

// Media Adapters
export {
	MediaAdapter,
	S3MediaAdapter,
	LocalMediaAdapter,
	LOCAL_PRIVATE_PREFIX,
	isSafeMediaKey,
	normalizeMediaPath,
	MediaSigner,
	issueUploadReceipt,
	verifyUploadReceipt,
	UPLOAD_RECEIPT_TTL_SECONDS,
} from './adapters/media';
export type {
	MediaUploadResult,
	MediaUploadOptions,
	MediaDeleteOptions,
	MediaUrlOptions,
	ResolveMediaOptions,
	MediaFormatContext,
	ResolvedMediaValue,
	S3MediaAdapterConfig,
	S3ClientLike,
	LocalMediaAdapterConfig,
} from './adapters/media';

// Validators
export { SchemaValidator } from './validators/SchemaValidator';
export { TableValidator } from './validators/TableValidator';

// Shared validation engine (used by both backend and frontend)
export { ValidationEngine, builtInRules, kindOf, isEmpty, resolveValidationCondition } from './validation';
export type {
	ValueKind,
	RuleContext,
	RuleDefinition,
	RuleViolation,
	ValidateValueOptions,
	ConditionContext,
	ValidationEngineImpl,
} from './validation';

// Internationalization (i18n). The universal server `t()` and `withLocale()` are
// SERVER-ONLY (they use AsyncLocalStorage), exported here from the server entry.
// The engine + types come from the browser-safe barrel and are reusable on both sides.
export { t, withLocale, getServerI18n, resolveServerLocale, registerServerI18n } from './i18n/serverT';
export { KratosI18n, createI18n } from './i18n/KratosI18n';
export { resolveRequestLocale, parseAcceptLanguage } from './i18n/resolveRequestLocale';
export type { LocaleSources } from './i18n/resolveRequestLocale';
export { coreResources } from './i18n/locales/core';
export type {
	I18nConfig,
	I18nResources,
	NamespaceResources,
	Catalog,
	Direction,
	TranslateOptions,
	Translator,
} from './i18n/types';

// Panel Types
export type {
	ActionHandler,
	ActionHandlerData,
	AdapterClass,
	PanelConfig,
	RegisteredResource,
	PanelMetadata,
	ResourceMetadata,
	ActionRequest,
	ActionResponse,
	NavigationBadge,
	NavigationOptions,
} from './panel/types';
export type { ActionDownload, SerializedActionDownload } from './panel/actionDownload';
export { ACTION_DOWNLOAD_CONTENT_TYPES, MAX_ACTION_DOWNLOAD_BYTES } from './panel/actionDownload';
export type { ActionCondition, ActionConditionContext, ActionState } from './tablebuilder/table/actions/Action';
export type { OptionsContext, PerRequestOptions } from './formbuilder/perRequestOptions';

// Types
export type {
	ResourceConfig,
	QueryParams,
	SearchMode,
	QueryResult,
	QueryBuilderRule,
	CreateResult,
	UpdateResult,
	DeleteResult,
	RelationConfig,
	SerializedRelation,
	RelationType,
	HookContext,
	HookHandler,
	ResourceHooks,
	ReadEvent,
	ReadOperation,
	ReadHookHandler,
	RevealEvent,
	RevealHookHandler,
	ScopeEvent,
	ScopeHandler,
	ScopeOperation,
	ResourceHandlers,
	ResourceHandlerContext,
} from './resource/types';
export { ValidationError } from './resource/types';
export { mask, FieldMask } from './resource/mask';
export type { MaskedFields, MaskOptions, RevealOptions, RevealLimit } from './resource/mask';
export {
	HttpError,
	BadRequestError,
	UnauthorizedError,
	ForbiddenError,
	NotFoundError,
	ConflictError,
	PayloadTooLargeError,
	TooManyRequestsError,
	ServiceUnavailableError,
	isHttpError,
} from './http/HttpError';
export type { HttpErrorOptions } from './http/HttpError';

// FormBuilder
export {
	FormBuilder,
	Field,
	Component,
	Serializer,
	TextInput,
	SelectInput,
	Textarea,
	Toggle,
	Section,
	Checkbox,
	Radio,
	DateTimePicker,
	ColorPicker,
	FileUpload,
	Repeater,
	TagsInput,
	RichEditor,
	Group,
	Tabs,
	Tab,
	HiddenInput,
	when,
} from './formbuilder';
export {
	traverseFormComponents,
	traverseComponent,
	getChildComponents,
	collectFieldNames,
	isValueComponent,
	isArrayScope,
} from './utils/formSchemaTraversal';

export type {
	FormContext,
	ConditionAst,
	ConditionOperator,
	ConditionOperation,
	FieldCondition,
	SerializedComponent,
	SerializedForm,
	ValidationRule,
	ValidationRules,
	KratosValidationRules,
	ValidationRuleName,
	ParameterizedRule,
	ValidationRuleInput,
} from './formbuilder';

// TableBuilder
export {
	Column,
	TableBuilder,
	TextColumn,
	IconColumn,
	ImageColumn,
	VideoColumn,
	MediaColumn,
	ColorColumn,
	TagsColumn,
	ViewColumn,
	BadgeColumn,
	CheckboxColumn,
	ToggleColumn,
	SelectColumn,
	TextInputColumn,
	Filter,
	SelectFilter,
	TernaryFilter,
	DateFilter,
	QueryBuilderFilter,
	CustomFilter,
	textConstraint,
	numberConstraint,
	booleanConstraint,
	selectConstraint,
	dateConstraint,
	equalsRule,
	notEqualsRule,
	greaterThanRule,
	greaterThanOrEqualRule,
	lessThanRule,
	lessThanOrEqualRule,
	betweenRule,
	notBetweenRule,
	isNullRule,
	isNotNullRule,
	beforeRule,
	afterRule,
	containsRule,
	startsWithRule,
	endsWithRule,
	inRule,
	notInRule,
	orRule,
	andRule,
	Action,
	BulkAction,
	ActionRegistry,
} from './tablebuilder';

export type {
	SerializedTable,
	SerializedColumn,
	SerializedAction,
	SerializedFilter,
	MediaType,
	MediaTypeFn,
	ThumbnailFn,
	TabDefinition,
	PopulateOption,
	GroupingConfig,
	MetricDefinition,
	MetricOperation,
	CountMetric,
	SumMetric,
	AvgMetric,
	MinMetric,
	MaxMetric,
	RatioMetric,
	FirstMetric,
	LastMetric,
	CountDistinctMetric,
	BaseMetric,
	Constraint,
	Operator,
	FiltersLayout,
	IconName,
	IconColor,
	FormatterFn,
	BatchFormatterFn,
	SearchableOptions,
} from './tablebuilder';

// Widgets
export { Widget } from './widgets/Widget';
export { StatsWidget } from './widgets/StatsWidget';
export { ChartWidget } from './widgets/ChartWidget';
export type { SerializedWidget, WidgetColor, WidgetColorContext } from './widgets/Widget';
export type { SerializedStatsWidget } from './widgets/StatsWidget';
export type { SerializedChartWidget, ChartDataPoint } from './widgets/ChartWidget';

// Pages and Blocks
export { Page } from './Page';
export type { SerializedPage } from './Page';
export type { RequestContext } from './RequestContext';
export { getRequestContext } from './RequestContextStorage';
export { Block } from './blocks/Block';
export { WidgetBlock } from './blocks/WidgetBlock';
export { TextBlock } from './blocks/TextBlock';
export type { SerializedTextBlock, TextBlockTone } from './blocks/TextBlock';
export { FormBlock } from './blocks/FormBlock';
export { TableBlock } from './blocks/TableBlock';
export { TabsBlock } from './blocks/TabsBlock';
export type { SerializedBlock } from './blocks/Block';
export type { SerializedWidgetBlock } from './blocks/WidgetBlock';
export type {
	SerializedFormBlock,
	FormBlockSubmitContext,
	FormBlockSubmitResult,
	FormBlockSubmitHandler,
} from './blocks/FormBlock';
export type { SerializedTableBlock } from './blocks/TableBlock';
export type { SerializedTabsBlock, SerializedTab } from './blocks/TabsBlock';

// Auth
export * from './auth';
// Auth store (5.0 guards): the store contract, the MikroORM store, its tables, pruning
export type {
	AuthStore,
	CodeResult,
	SessionStage,
	StoredIdentity,
	StoredSession,
	StoredToken,
	AuthStorePruneResult,
	MikroOrmAuthStoreOptions,
	AuthMigrationClass,
	AuthMigrationDialect,
	AuthStorePruneOptions,
	AuthStorePruneSchedule,
	AuthStoreContractTestTools,
	AuthStoreContractOptions,
} from './auth/store/index.js';
export {
	MikroOrmAuthStore,
	authEntities,
	authMigrations,
	AUTH_MIGRATION_NAME,
	scheduleAuthStorePrune,
	runAuthStoreContract,
} from './auth/store/index.js';
export { primaryKeyWhere } from './orm/primaryKey';
export { mergeHooks } from './utils/panelHelpers';

// Plugins
export { Plugin } from './plugins/Plugin';
export type { Exporter, ExportContext, ExportResult } from './panel/export';
export type {
	MetadataFilterHook,
	SchemaFilterHook,
	PageBlocksFilterHook,
	PageAccessCheckHook,
	DataFilterHook,
	CapabilitiesFilterHook,
	ActionAccessCheckHook,
	MediaHookContext,
	MediaAccessCheckHook,
	MediaHooks,
	MediaHookHandler,
	DataOperation,
	DataFilterDetails,
	ResourceCapabilities,
} from './panel/PanelHooks';
export { makeConfigurable } from './utils/configurable';
export type { Configurator } from './utils/configurable';

// Admin client scaffolding
export { scaffoldAdminClient } from './scaffold/adminClient.js';
export type { ScaffoldAdminClientResult } from './scaffold/adminClient.js';

// Background jobs (the Redis driver loads @redis/client lazily, only when configured)
export { defineJob } from './jobs/defineJob.js';
export type { JobDefinition, JobDispatcher } from './jobs/defineJob.js';
export { schedule, Schedule } from './jobs/schedule.js';
export type { ScheduleOptions } from './jobs/schedule.js';
export { RetryLater, UnrecoverableError, JobTimeoutError, JobDataError } from './jobs/errors.js';
export { JobManager } from './jobs/JobManager.js';
export type {
	JobsConfig,
	JobsDriver,
	RedisDriverConfig,
	JobsAdminOptions,
	JobsGateContext,
	JobEventMap,
	JobSummary,
	JobsFake,
} from './jobs/JobManager.js';
export { Worker } from './jobs/Worker.js';
export type { WorkerOptions } from './jobs/Worker.js';
export type {
	JobState,
	JobRecord,
	JobContext,
	JobOptions,
	Backoff,
	DispatchOptions,
	DispatchResult,
	UniqueOptions,
} from './jobs/types.js';
export type { JobStore, StoredSchedule, WorkerInfo } from './jobs/store/JobStore.js';
export { jobsMigrations } from './jobs/store/sql/migrations.js';
export { jobsEntities } from './jobs/register.js';
