import React, { useState, useEffect, useId, useRef, useMemo } from 'react';
import { useFormContext } from 'react-hook-form';
import { getFieldError } from '../utils/fieldErrors';
import { useDropzone } from 'react-dropzone';
import { Check, Upload, File, Trash2, Loader2 } from 'lucide-react';
import { FieldProps } from '../types';
import { cn } from '../utils/classNames';
import { FieldMessages } from './utils/FieldMessages';
import { ViewFieldWrapper } from './utils/ViewFieldWrapper';
import { MediaPreviewModal } from './utils/MediaPreviewModal';
import { authenticatedFetch } from '../api/authenticatedFetch';
import { useCustomField } from '../hooks/useCustomField';
import { useFieldA11y } from '../hooks/useFieldA11y';
import { reachableIn } from '../hooks/useFocusTrap';
import { useFormReset, usePendingInput } from '../hooks/useFormInput';
import { useStableCallback } from '../hooks/useStableCallback';
import { useValidation } from '../hooks/useValidation';
import { getActiveLocale, translate } from '../i18n/activeLocale';

/**
 * Represents a file in the upload field
 */
interface FileItem {
	/** Unique identifier for this file item */
	id: string;
	/** Storage key (from server after upload) */
	key?: string;
	/** Storage adapter name */
	bucket?: string;
	/** Display URL (server URL or local blob) */
	url?: string;
	/** Local file object (for new uploads) */
	file?: File;
	/** Local blob URL for preview */
	blobUrl?: string;
	/** Signed upload receipt from the server: authorizes deleting this fresh upload */
	receipt?: string;
	/** Upload status */
	status: 'pending' | 'uploading' | 'uploaded' | 'existing' | 'error';
	/** Error message if status is 'error' */
	error?: string;
}

/**
 * Server response for media upload
 */
interface UploadResponse {
	data: {
		url: string;
		key: string;
		bucket?: string;
		receipt?: string;
	};
}

/** Delete payload for a fresh upload: key, bucket and the receipt that authorizes it. */
const deletePayloadFor = (file: FileItem): { key: string; bucket?: string; receipt?: string } => ({
	key: file.key!,
	...(file.bucket ? { bucket: file.bucket } : {}),
	...(file.receipt ? { receipt: file.receipt } : {}),
});

/**
 * Generate a unique ID for file tracking
 */
const generateId = () => `file-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

/**
 * Convert File to base64 string
 */
const fileToBase64 = (file: File): Promise<string> => {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const result = reader.result as string;
			resolve(result.split(',')[1]);
		};
		reader.onerror = reject;
		reader.readAsDataURL(file);
	});
};

/**
 * Format bytes to human readable size
 */
const formatFileSize = (bytes: number): string => {
	const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'];
	const i = bytes < 1 ? 0 : Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
	return new Intl.NumberFormat(getActiveLocale(), {
		style: 'unit',
		unit: units[i],
		unitDisplay: i === 0 ? 'long' : 'short',
		maximumFractionDigits: 2,
	}).format(bytes / 1024 ** i);
};

const isBusy = (file: FileItem) => file.status === 'pending' || file.status === 'uploading';

/** The items of a form value: `{ key, bucket, url }` from the server, or a storage key. */
const existingFiles = (value: any): FileItem[] =>
	(Array.isArray(value) ? value : [value]).flatMap((item: any): FileItem[] => {
		if (item && typeof item === 'object' && item.key) {
			// Use url if available, fallback to key
			const { key, bucket, receipt } = item;
			return [
				{
					id: generateId(),
					key,
					bucket,
					receipt,
					url: item.url || key,
					status: receipt ? 'uploaded' : 'existing',
				},
			];
		}
		return typeof item === 'string' && item ? [{ id: generateId(), key: item, url: item, status: 'existing' }] : [];
	});

/**
 * Check if a URL points to an image
 */
const isImageUrl = (url?: string): boolean => {
	if (!url) return false;
	if (url.startsWith('blob:')) return true;
	// (no SVG: it can hold scripts)
	if (/^data:image\/(png|jpeg|webp|avif|gif);base64,/i.test(url)) return true;
	return /\.(jpg|jpeg|png|gif|webp|svg|bmp)$/i.test(url);
};

/**
 * Check if a URL points to a video
 */
const isVideoUrl = (url?: string): boolean => {
	if (!url) return false;
	return /\.(mp4|webm|ogg|mov|m4v)$/i.test(url);
};

/**
 * Check if a URL points to an audio file
 */
const isAudioUrl = (url?: string): boolean => {
	if (!url) return false;
	return /\.(mp3|wav|ogg|m4a)$/i.test(url);
};

type ViewMediaType = 'image' | 'video' | 'audio';

function FileUploadViewField({ label, value }: { label?: string; value: any }) {
	const [previewOpen, setPreviewOpen] = useState(false);
	const [previewUrl, setPreviewUrl] = useState<string | null>(null);
	const [previewType, setPreviewType] = useState<ViewMediaType>('image');

	const displayValue = value || null;
	const filesArray = Array.isArray(displayValue) ? displayValue : displayValue ? [displayValue] : [];

	if (filesArray.length === 0) {
		return <ViewFieldWrapper label={label}>-</ViewFieldWrapper>;
	}

	const openPreview = (url: string, type: ViewMediaType) => {
		setPreviewUrl(url);
		setPreviewType(type);
		setPreviewOpen(true);
	};

	return (
		<ViewFieldWrapper label={label}>
			<div className="flex flex-wrap gap-4">
				{filesArray.map((file: any, index: number) => {
					const fileUrl = typeof file === 'object' && file !== null ? file.url || file.key : file;
					if (!fileUrl) {
						return null;
					}

					const image = isImageUrl(fileUrl);
					const video = isVideoUrl(fileUrl);

					if (video) {
						return (
							<div key={index} className="relative">
								<video
									src={fileUrl}
									controls
									className="w-72 h-44 rounded-lg border border-border object-cover bg-black"
									onClick={e => {
										e.stopPropagation();
										openPreview(fileUrl, 'video');
									}}
								/>
							</div>
						);
					}

					if (image) {
						return (
							<div key={index} className="relative">
								<button
									type="button"
									onClick={() => openPreview(fileUrl, 'image')}
									className="block rounded-lg hover:opacity-80 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
									<img
										src={fileUrl}
										alt={translate('core:file.open', {
											name: `${label || translate('core:common.image')} ${index + 1}`,
										})}
										className="w-40 h-40 object-cover rounded-lg border border-border"
									/>
								</button>
							</div>
						);
					}

					return (
						<div
							key={index}
							className="flex items-center gap-2 p-2 border border-border rounded-lg bg-surface">
							<File size={20} className="text-fg-secondary" />
							<span className="text-sm text-fg">
								{typeof file === 'object' && file !== null
									? file.key || translate('core:common.file')
									: translate('core:common.file')}
							</span>
						</div>
					);
				})}
			</div>

			{previewUrl && (
				<MediaPreviewModal
					isOpen={previewOpen}
					onClose={() => setPreviewOpen(false)}
					mediaUrl={previewUrl}
					mediaType={previewType}
					title={label}
					autoplay={previewType === 'video'}
					controls
				/>
			)}
		</ViewFieldWrapper>
	);
}

export function FileUploadField({
	name,
	label,
	helperText,
	hint,
	hintIcon,
	hintColor,
	acceptedFileTypes = [],
	maxSize,
	minSize,
	multiple = false,
	maxFiles,
	disabled: isDisabled,
	readOnly,
	visibility,
	directory,
	bucket,
	apiBaseUrl,
	resource,
	mode,
	value,
	validation,
	operation,
}: FieldProps & {
	visibility?: 'public' | 'private';
	directory?: string;
	bucket?: string;
	apiBaseUrl?: string;
	resource?: string;
}) {
	// View mode: render formatted display (with image/video preview)
	if (mode === 'view') {
		return <FileUploadViewField label={label} value={value} />;
	}

	const disabled = isDisabled || readOnly;
	const {
		setValue,
		watch,
		formState: { errors: formErrors },
	} = useFormContext();
	const [files, setFiles] = useState<FileItem[]>([]);
	const [errors, setErrors] = useState<string[]>([]);
	// The list as it is now: an upload ends long after the render that started it
	const filesRef = useRef(files);
	const updateFiles = (update: (files: FileItem[]) => FileItem[]) => {
		filesRef.current = update(filesRef.current);
		setFiles(filesRef.current);
	};

	// Preview state for edit mode
	const [editPreviewOpen, setEditPreviewOpen] = useState(false);
	const [editPreviewUrl, setEditPreviewUrl] = useState<string | null>(null);
	const [editPreviewType, setEditPreviewType] = useState<ViewMediaType>('image');

	const currentValue = watch(name);

	// Evaluate validation conditions with form context
	const validationResult = useValidation(validation?.rules || [], operation, name, label);
	const isRequired = validationResult.required !== undefined;
	const fieldError = getFieldError(formErrors, name);
	const a11y = useFieldA11y(name, {
		error: fieldError,
		required: isRequired,
		disabled,
		described: helperText || hint,
	});
	const ids = useId();
	const root = useRef<HTMLDivElement>(null);
	const focus = () => reachableIn(root.current)[0]?.focus();

	// A form saved now would be saved without the file
	const rules = useMemo(
		() => ({
			...validationResult,
			validate: {
				...validationResult.validate,
				uploading: () => !filesRef.current.some(isBusy) || translate('core:file.still_uploading'),
				uploaded: () =>
					!filesRef.current.some(f => f.status === 'error') || translate('core:file.not_uploaded'),
			},
		}),
		[validationResult],
	);
	useCustomField(name, rules, focus);

	// Compute endpoints
	// Use generic media endpoint if no resource is provided, otherwise use resource-specific endpoint
	const uploadEndpoint = useMemo(() => {
		if (!apiBaseUrl) return null;
		if (resource) {
			return `${apiBaseUrl}/${resource}/media/upload`;
		}
		return `${apiBaseUrl}/media/upload`;
	}, [apiBaseUrl, resource]);

	const deleteEndpoint = useMemo(() => {
		if (!apiBaseUrl) return null;
		if (resource) {
			return `${apiBaseUrl}/${resource}/media/delete`;
		}
		return `${apiBaseUrl}/media/delete`;
	}, [apiBaseUrl, resource]);

	/**
	 * Upload a single file to the server. Rejects with the server's reason.
	 */
	const uploadFile = async (file: File): Promise<UploadResponse['data']> => {
		if (!uploadEndpoint) throw new Error();
		const response = await authenticatedFetch(
			uploadEndpoint,
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					file: await fileToBase64(file),
					filename: file.name,
					contentType: file.type,
					fieldName: name,
					isArray: multiple,
					path: directory,
					visibility,
					bucket, // Pass bucket adapter name
				}),
			},
			apiBaseUrl,
		);
		const result = await response.json().catch(() => null);
		if (!response.ok || !result?.data?.url || !result.data.key) throw new Error(result?.message);
		return result.data;
	};

	/**
	 * Delete a file from bucket
	 */
	const deleteFromStorage = async (payload: { key: string; bucket?: string; receipt?: string }): Promise<boolean> => {
		if (!deleteEndpoint) return true;

		try {
			const response = await authenticatedFetch(
				deleteEndpoint,
				{
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(payload),
				},
				apiBaseUrl,
			);
			return response.ok;
		} catch (error) {
			console.error('Delete error:', error);
			return false;
		}
	};

	// The value this field wrote last, to tell when it is set from outside
	const writtenValue = useRef('');

	/**
	 * Update form value with current keys
	 * Backend will automatically detect deletions by comparing with existing record
	 */
	const updateFormValue = useStableCallback((shouldValidate = true) => {
		// Existing files are sent as their key; files uploaded here carry the upload's
		// receipt, which the server requires before it stores a new key on the record.
		const keys = filesRef.current
			.filter(f => f.key && (f.status === 'uploaded' || f.status === 'existing'))
			.map(f =>
				f.status === 'uploaded' && f.receipt
					? { key: f.key!, ...(f.bucket ? { bucket: f.bucket } : {}), receipt: f.receipt }
					: f.key!,
			);
		const next = multiple ? keys : keys[0] || null;
		writtenValue.current = JSON.stringify(next);
		// (no error for what is still uploading, until the form is submitted)
		setValue(name, next, { shouldValidate: shouldValidate && !filesRef.current.some(isBusy) });
	});

	// Show a value that comes from outside: the record's, or a reset form's (which has no files
	// left of what was uploaded since)
	const valueText = JSON.stringify(currentValue || (multiple ? [] : null));
	useEffect(() => {
		if (valueText === writtenValue.current) return;
		if (!currentValue) {
			writtenValue.current = valueText;
			if (filesRef.current.length > 0) updateFiles(() => []);
			return;
		}
		updateFiles(() => existingFiles(currentValue));
		updateFormValue(false);
	}, [valueText]);

	// Failed and running uploads are in no value: they go with a reset, and count as input
	useFormReset(() => {
		updateFiles(() => (currentValue ? existingFiles(currentValue) : []));
		setErrors([]);
	});
	usePendingInput(
		name,
		files
			.filter(f => isBusy(f) || f.status === 'error')
			.map(f => f.id)
			.join() || undefined,
	);

	/**
	 * Handle file drop/selection
	 */
	const onDrop = async (acceptedFiles: File[], rejectedFiles: any[]) => {
		const rejections = rejectedFiles.flatMap(({ file, errors: fileErrors }) =>
			fileErrors.map((error: any) => {
				switch (error.code) {
					case 'file-too-large':
						return translate('core:file.too_large', {
							name: file.name,
							size: formatFileSize((maxSize ?? 0) * 1024),
						});
					case 'file-too-small':
						return translate('core:file.too_small', {
							name: file.name,
							size: formatFileSize((minSize ?? 0) * 1024),
						});
					case 'file-invalid-type':
						return translate('core:file.wrong_type', { name: file.name });
					case 'too-many-files':
						return translate('core:file.too_many', { max: remainingSlots });
					default:
						return `${file.name}: ${error.message}`;
				}
			}),
		);
		// (every file of a selection that is too large says so)
		setErrors([...new Set<string>(rejections)]);
		if (acceptedFiles.length === 0) return;

		const newFiles: FileItem[] = acceptedFiles.map(file => ({
			id: generateId(),
			file,
			blobUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
			status: 'pending',
		}));
		// Choosing a file again is another try of the one that failed
		const isRetried = (f: FileItem) =>
			f.status === 'error' && (!multiple || acceptedFiles.some(file => file.name === f.file?.name));
		updateFiles(current => [...current.filter(f => !isRetried(f)), ...newFiles]);

		for (const { id, file, blobUrl } of newFiles) {
			const set = (change: Partial<FileItem>) =>
				updateFiles(current => current.map(f => (f.id === id ? { ...f, ...change } : f)));
			set({ status: 'uploading' });
			try {
				const data = await uploadFile(file!);
				const uploaded = { key: data.key, bucket: data.bucket ?? bucket, url: data.url, receipt: data.receipt };
				if (!filesRef.current.some(f => f.id === id)) {
					// The form was reset meanwhile
					void deleteFromStorage(deletePayloadFor({ id, status: 'uploaded', ...uploaded }));
					continue;
				}
				// Revoke blob URL since we have server URL now
				if (blobUrl) URL.revokeObjectURL(blobUrl);
				set({ ...uploaded, blobUrl: undefined, status: 'uploaded' });
			} catch (error: any) {
				set({ status: 'error', error: error?.message || translate('core:toast.upload_failed') });
			}
			updateFormValue();
		}
	};

	/**
	 * Remove a file
	 * Backend will automatically detect deletions by comparing with existing record
	 */
	const removeFile = async (file: FileItem) => {
		if (file.key && file.status === 'uploaded') {
			// Delete immediately (not saved to DB yet) - backend will handle existing files
			if (!(await deleteFromStorage(deletePayloadFor(file)))) {
				setErrors([translate('core:file.delete_failed')]);
				return;
			}
		}
		if (file.blobUrl) URL.revokeObjectURL(file.blobUrl);
		// Its button had the focus
		focusAfterRemoval.current = true;
		updateFiles(current => current.filter(f => f.id !== file.id));
		updateFormValue();
	};
	const focusAfterRemoval = useRef(false);
	useEffect(() => {
		if (focusAfterRemoval.current) focus();
		focusAfterRemoval.current = false;
	}, [files]);

	// Calculate upload limits
	const validFileCount = files.filter(f => f.status !== 'error').length;
	const maxAllowed = multiple ? maxFiles || Infinity : 1;
	const remainingSlots = Math.max(0, maxAllowed - validFileCount);
	const isAtLimit = remainingSlots <= 0;

	// Dropzone config
	const { getRootProps, getInputProps, isDragActive } = useDropzone({
		onDrop,
		accept:
			acceptedFileTypes.length > 0
				? acceptedFileTypes.reduce((acc, type) => ({ ...acc, [type]: [] }), {})
				: undefined,
		maxSize: maxSize ? maxSize * 1024 : undefined,
		minSize: minSize ? minSize * 1024 : undefined,
		multiple,
		maxFiles: remainingSlots,
		disabled: disabled || isAtLimit,
	});

	// Get display URL for a file
	const getDisplayUrl = (file: FileItem): string | undefined => file.url || file.blobUrl;

	// Get display name for a file
	const getDisplayName = (file: FileItem): string => {
		if (file.file?.name) return file.file.name;
		return (file.url || file.key)?.split('/').pop() || translate('core:common.file');
	};

	const openEditPreview = (url: string, type: ViewMediaType) => {
		setEditPreviewUrl(url);
		setEditPreviewType(type);
		setEditPreviewOpen(true);
	};

	return (
		<div ref={root} {...a11y.group} aria-labelledby={label ? a11y.label.id : undefined} className="space-y-2">
			{/* Label */}
			{label && (
				<label
					id={a11y.label.id}
					htmlFor={`${ids}input`}
					className="block text-sm font-medium text-fg-secondary">
					{label}
					{isRequired && (
						<span className="text-danger-text ml-1" aria-hidden="true">
							*
						</span>
					)}
				</label>
			)}

			{/* Dropzone */}
			{isAtLimit ? (
				<div className="border-2 border-dashed rounded-lg p-6 text-center border-border bg-muted">
					<Check className="mx-auto h-12 w-12 text-success-text" strokeWidth={1.5} aria-hidden="true" />
					<p className="mt-2 text-sm text-fg-secondary">
						{multiple
							? translate('core:file.limit_reached', { max: maxFiles })
							: translate('core:file.uploaded')}
					</p>
					{!disabled && (
						<p className="mt-1 text-xs text-fg-muted">
							{translate(multiple ? 'core:file.remove_to_add' : 'core:file.remove_to_replace')}
						</p>
					)}
				</div>
			) : (
				<div
					{...getRootProps({
						role: 'button',
						'aria-labelledby': `${label ? `${a11y.label.id} ` : ''}${ids}action`,
						'aria-describedby': [`${ids}limits`, a11y.group['aria-describedby']].filter(Boolean).join(' '),
						'aria-disabled': disabled || undefined,
					})}
					className={cn(
						'border-2 border-dashed rounded-lg p-6 text-center transition-colors',
						'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
						isDragActive
							? 'border-accent bg-accent-soft'
							: fieldError
								? 'border-danger'
								: 'border-input-border',
						disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer hover:border-accent',
					)}>
					<input {...getInputProps({ id: `${ids}input`, disabled })} />
					<Upload className="mx-auto h-12 w-12 text-fg-muted" strokeWidth={1.5} aria-hidden="true" />
					<p id={`${ids}action`} className="mt-2 text-sm text-fg-secondary">
						{isDragActive ? (
							<span className="font-semibold text-accent-text">{translate('core:file.drop_here')}</span>
						) : (
							<>
								<span className="font-semibold text-accent-text">
									{translate('core:file.click_to_upload')}
								</span>{' '}
								{translate('core:file.or_drag_drop')}
							</>
						)}
					</p>
					<p id={`${ids}limits`} className="mt-1 text-xs text-fg-muted">
						{[
							acceptedFileTypes.length > 0
								? acceptedFileTypes.join(', ')
								: translate('core:file.any_type'),
							maxSize && translate('core:file.max_size', { size: formatFileSize(maxSize * 1024) }),
							multiple &&
								maxFiles &&
								translate('core:file.count', { count: validFileCount, max: maxFiles }),
						]
							.filter(Boolean)
							.join(' • ')}
					</p>
				</div>
			)}

			{/* Errors */}
			<div role="alert" className="space-y-1 empty:hidden">
				{errors.map(error => (
					<p key={error} className="text-sm text-danger-text">
						{error}
					</p>
				))}
			</div>

			<FieldMessages
				{...a11y.messages}
				error={fieldError}
				helperText={helperText}
				hint={hint}
				hintIcon={hintIcon}
				hintColor={hintColor}
			/>

			{/* File list */}
			{files.length > 0 && (
				<div className="space-y-2 mt-4">
					{files.map(file => {
						const displayUrl = getDisplayUrl(file);
						const displayName = getDisplayName(file);
						const isImage = (displayUrl && isImageUrl(displayUrl)) || file.file?.type?.startsWith('image/');
						const isVideo = (displayUrl && isVideoUrl(displayUrl)) || file.file?.type?.startsWith('video/');
						const isAudio = (displayUrl && isAudioUrl(displayUrl)) || file.file?.type?.startsWith('audio/');
						const isLoading = isBusy(file);
						const hasError = file.status === 'error';

						return (
							<div
								key={file.id}
								className={cn(
									'flex items-center justify-between p-3 bg-muted rounded-lg border',
									hasError ? 'border-danger' : 'border-border',
								)}>
								<div className="flex items-center space-x-3 flex-1 min-w-0">
									{/* Thumbnail */}
									{displayUrl && (isImage || isVideo || isAudio) ? (
										<button
											type="button"
											onClick={() =>
												openEditPreview(
													displayUrl,
													isVideo ? 'video' : isAudio ? 'audio' : 'image',
												)
											}
											aria-label={translate('core:file.open', { name: displayName })}
											className="h-14 w-14 shrink-0 rounded overflow-hidden flex items-center justify-center bg-muted hover:opacity-80 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
											{isImage ? (
												<img src={displayUrl} alt="" className="h-full w-full object-cover" />
											) : isVideo ? (
												<div className="h-full w-full flex items-center justify-center bg-black text-white text-xs">
													<span className="px-1">{translate('core:file.video')}</span>
												</div>
											) : (
												<div className="h-full w-full flex items-center justify-center bg-linear-to-r from-blue-600 to-purple-600 text-white text-xs">
													<span className="px-1">{translate('core:file.audio')}</span>
												</div>
											)}
										</button>
									) : (
										<div className="h-10 w-10 bg-muted rounded flex items-center justify-center">
											<File className="h-6 w-6 text-fg-muted" />
										</div>
									)}

									{/* File info */}
									<div className="flex-1 min-w-0">
										<p
											id={`${ids}${file.id}`}
											className="text-sm font-medium text-fg truncate"
											title={displayName}>
											{displayName}
										</p>
										<div role="status" className="text-xs">
											{isLoading ? (
												<p className="text-accent-text flex items-center gap-1">
													<Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
													{translate(
														file.status === 'pending'
															? 'core:file.waiting'
															: 'core:file.uploading',
													)}
												</p>
											) : hasError ? (
												<p className="text-danger-text">{file.error}</p>
											) : (
												<p className="text-success-text">
													{translate(
														file.status === 'existing'
															? 'core:file.saved'
															: 'core:file.uploaded',
													)}
												</p>
											)}
										</div>
										{file.file && !hasError && (
											<p className="text-xs text-fg-muted">{formatFileSize(file.file.size)}</p>
										)}
									</div>
								</div>

								{/* Remove button */}
								<button
									type="button"
									onClick={() => removeFile(file)}
									aria-label={translate('core:file.remove')}
									aria-describedby={`${ids}${file.id}`}
									title={translate('core:file.remove')}
									className="ml-3 rounded p-1 text-danger-text hover:bg-danger-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 disabled:cursor-not-allowed"
									disabled={disabled || isLoading}>
									<Trash2 className="h-5 w-5" />
								</button>
							</div>
						);
					})}
				</div>
			)}

			{/* Edit mode media preview */}
			{editPreviewUrl && (
				<MediaPreviewModal
					isOpen={editPreviewOpen}
					onClose={() => setEditPreviewOpen(false)}
					mediaUrl={editPreviewUrl}
					mediaType={editPreviewType}
					title={typeof label === 'string' ? label : undefined}
					autoplay={editPreviewType === 'video' || editPreviewType === 'audio'}
					controls
				/>
			)}
		</div>
	);
}
