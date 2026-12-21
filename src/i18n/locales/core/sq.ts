// Core SERVER framework strings (Albanian / Shqip). Namespace: `core`.
// Mirrors the keys in `./en.ts`.

const sq = {
	// Generic action results.
	'action.completed': 'Veprimi u krye me sukses',
	'action.failed': 'Veprimi dështoi',
	'action.name_required': 'Emri i veprimit është i detyrueshëm',
	'action.data_required': 'Të dhënat e veprimit janë të detyrueshme',
	'action.handler_not_found': 'Trajtuesi i veprimit "{action}" nuk u gjet',
	'action.no_permission': 'Nuk keni leje për të kryer këtë veprim',
	'action.no_permission_bulk': 'Nuk keni leje për të vepruar mbi këto regjistrime',
	'action.no_valid_records': 'Nuk u gjetën regjistrime të vlefshme',
	'action.not_available': 'Ky veprim nuk është i disponueshëm për këtë regjistrim',

	// Records / access.
	'record.not_found': 'Regjistrimi nuk u gjet',
	'record.access_denied_view': 'Qasja për të parë këtë regjistrim u refuzua',
	'record.access_denied_update': 'Nuk keni leje të përditësoni këtë regjistrim',
	'record.access_denied_delete': 'Nuk keni leje të fshini një nga këto regjistrime',
	'record.read_only': 'Këto regjistrime janë vetëm për lexim',
	'record.created': 'Regjistrimi u krijua me sukses',
	'record.updated': 'Regjistrimi u përditësua me sukses',
	'record.deleted': 'Regjistrimi u fshi me sukses',
	'request.ids_required': 'Lista e ids është e detyrueshme',

	// Export.
	'export.no_exporter': 'Nuk ka eksportues të regjistruar për formatin "{format}"',
	'export.no_permission': 'Nuk keni leje për të eksportuar këtë burim',

	'access.operation_disabled': 'Veprimi {operation} është i çaktivizuar për këtë burim',

	'relation.not_found': 'Relacioni nuk u gjet',
	'relation.related_not_found': 'Burimi i lidhur nuk u gjet',
	'relation.update_unsupported':
		'Përditësimi i relacionit nuk mbështetet. Përditësoni regjistrimin e lidhur drejtpërdrejt përmes endpoint-it të tij.',

	'media.no_permission_manage': 'Nuk keni leje për të menaxhuar median për këtë burim',
	'media.file_required': 'Të dhënat e skedarit janë të detyrueshme',
	'media.no_permission_upload': 'Nuk keni leje për të ngarkuar këtë skedar',
	'media.adapter_not_found': 'Adaptuesi i medias nuk u gjet',
	'media.invalid_field_value': 'Ngarkojeni sërish skedarin: ky skedar nuk është ngarkuar nga ju',
	'media.key_required': 'Çelësi i skedarit është i detyrueshëm',
	'media.no_permission_delete': 'Nuk keni leje për të fshirë këtë skedar',
	'media.deleted': 'Skedari u fshi me sukses',

	'page.not_found': 'Faqja "{slug}" nuk u gjet',
	'page.access_denied': 'Qasja në këtë faqe u refuzua',
	'page.block_not_found': 'Formulari "{block}" nuk u gjet në këtë faqe',
	'page.form_submitted': 'U dërgua',

	'resource.not_found': 'Burimi "{slug}" nuk u gjet',

	'auth.request_failed': 'Vërtetimi dështoi',
	'auth.login_failed': 'Hyrja dështoi',
	'auth.invalid_credentials': 'Kredenciale të pavlefshme',
	'auth.challenge_expired': 'Ky hap i hyrjes ka skaduar. Kthehuni dhe hyni përsëri.',
	'auth.challenge_locked': 'Shumë përgjigje të gabuara. Kthehuni dhe hyni përsëri.',
	'auth.challenge_wait':
		'Shumë përgjigje të gabuara. Provoni përsëri pas {minutes, plural, one {# minute} other {# minutash}}.',
	'auth.verification_failed': 'Verifikimi dështoi. Kontrolloni çfarë shkruat dhe provoni përsëri.',
	'auth.too_many_attempts': 'Shumë përpjekje. Hyni përsëri më vonë.',
	'auth.provider_required': 'Emri i ofruesit është i detyrueshëm',
	'auth.challenge_fields_required': 'Lloji i sfidës është i detyrueshëm',
	'auth.no_token': 'Nuk jeni identifikuar',
	'auth.logged_out': 'Dolët me sukses',
	'auth.missing_oauth_params': 'Mungon parametri code ose state',
	'auth.invalid_state': 'Parametër state i pavlefshëm',
	'auth.cross_site_request': 'Kërkesa nga një faqe tjetër u refuzua.',
	'auth.account_disabled': 'Kjo llogari nuk mund të hyjë.',
	'auth.invalid_redirect': 'Adresë ridrejtimi e pavlefshme',
	'auth.oauth_failed': 'Autentifikimi OAuth dështoi',
	'auth.unauthorized_no_token': 'I paautorizuar: identifikohuni më parë',
	'auth.unauthorized_invalid_token': 'I paautorizuar: sesioni ose token-i është i pavlefshëm ose ka skaduar',
	'auth.csrf_mismatch': 'Mospërputhje e token-it CSRF',
	'auth.unknown_guard': 'Roje e panjohur "{guard}"',
	'auth.missing_ability': 'Ky token nuk e lejon këtë veprim.',
	'auth.credentials_required': 'Shkruani email-in dhe fjalëkalimin.',
	'auth.password_too_long': 'Ky fjalëkalim është shumë i gjatë (të shumtën 72 bajte).',
	'auth.token_name_required': 'Token-i ka nevojë për një emër.',
	'auth.token_wrong_source': 'Kjo roje token-esh nuk pranon përdorues të këtij lloji.',
	'auth.token_user_missing': 'Ky përdorues nuk ekziston.',
	'auth.token_bad_abilities': 'Aftësitë duhet të jenë një listë emrash.',
	'auth.token_abilities_not_held': 'Një token nuk mund të japë aftësi që nuk i ka.',
	'auth.token_expiry_required': 'Token-i ka nevojë për një afat skadimi.',
	'auth.token_lifetime_too_long': 'Ky token do të jetonte më gjatë se sa lejon roja.',
	'auth.too_many_tokens': 'Keni tashmë {max} token-e: revokoni njërin më parë.',

	// Validation messages.
	'validation.required': 'Fusha "{label}" është e detyrueshme',
	'validation.email': 'Fusha "{label}" duhet të jetë një email i vlefshëm',
	'validation.url': 'Fusha "{label}" duhet të jetë një URL e vlefshme',
	'validation.integer': 'Fusha "{label}" duhet të jetë një numër i plotë',
	'validation.numeric': 'Fusha "{label}" duhet të jetë një numër',
	'validation.alpha': 'Fusha "{label}" mund të përmbajë vetëm shkronja',
	'validation.alpha_num': 'Fusha "{label}" mund të përmbajë vetëm shkronja dhe numra',
	'validation.alpha_dash': 'Fusha "{label}" mund të përmbajë vetëm shkronja, numra, vija dhe nënvija',
	'validation.uuid': 'Fusha "{label}" duhet të jetë një UUID i vlefshëm',
	'validation.json': 'Fusha "{label}" duhet të jetë JSON i vlefshëm',
	'validation.regex': 'Formati i fushës "{label}" është i pavlefshëm',

	'validation.min.string': 'Fusha "{label}" duhet të ketë të paktën {param} karaktere',
	'validation.max.string': 'Fusha "{label}" nuk mund të ketë më shumë se {param} karaktere',
	'validation.min.number': 'Fusha "{label}" duhet të jetë të paktën {param}',
	'validation.max.number': 'Fusha "{label}" nuk mund të jetë më e madhe se {param}',
	'validation.min_value': 'Fusha "{label}" duhet të jetë të paktën {param}',
	'validation.max_value': 'Fusha "{label}" nuk mund të jetë më e madhe se {param}',

	'validation.same': 'Fusha "{label}" duhet të përputhet me {param}',
	'validation.confirmed': 'Konfirmimi i fushës "{label}" nuk përputhet',

	'validation.invalid': 'Fusha "{label}" është e pavlefshme',
	'validation.type.string': 'Fusha "{label}" duhet të jetë tekst',
	'validation.type.number': 'Fusha "{label}" duhet të jetë numër',
	'validation.type.boolean': 'Fusha "{label}" duhet të jetë vlerë logjike',
	'validation.type.array': 'Fusha "{label}" duhet të jetë varg',
	'validation.type.array_items': 'Fusha "{label}" duhet të jetë një varg me tekste ose numra',
	'validation.type.object': 'Fusha "{label}" duhet të jetë objekt',
	'validation.type.date': 'Fusha "{label}" duhet të jetë një datë e vlefshme',
	'validation.readonly': 'Fusha "{label}" është vetëm për lexim',
	'validation.invalid_option': 'Fusha "{label}" ka një opsion të pavlefshëm',
	'record.deleted_count': '{count} regjistrim(e) u fshinë me sukses',
	'auth.provider_not_found': 'Ofruesi "{provider}" nuk u gjet',
	'auth.provider_no_oauth': 'Ofruesi "{provider}" nuk mbështet OAuth',
	'auth.provider_no_oauth_callback': 'Ofruesi "{provider}" nuk mbështet OAuth callback',
	'search.failed': 'Kërkimi global dështoi',
};

export default sq;
