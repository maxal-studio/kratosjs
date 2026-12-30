import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { FormRenderer } from '../../FormRenderer';
import { ApiError } from '../../api/http';
import { authenticatedFetch } from '../../api/authenticatedFetch';
import { handleRedirect } from '../../utils/redirectHandler';
import { translate } from '../../i18n/activeLocale';
import { ErrorAlert } from '../ui/ErrorAlert';
import { Spinner } from '../ui/Spinner';
import { BlockRenderer } from './BlockRenderer';

export interface FormBlockRendererProps {
	block: any;
	apiBaseUrl?: string;
}

export function FormBlockRenderer({ block, apiBaseUrl }: FormBlockRendererProps) {
	const navigate = useNavigate();
	const [error, setError] = useState<string | null>(null);
	const [successMessage, setSuccessMessage] = useState<string | null>(null);
	const [initialData, setInitialData] = useState<Record<string, any>>(block.initialData || {});
	const [loading, setLoading] = useState<boolean>(!!block.dataUrl);
	// Blocks a FormBlock.onSubmit returned (rendered under the form) and their widget data
	const [result, setResult] = useState<{ blocks: any[]; widgetData?: Record<string, any> } | null>(null);

	// Fetch initial data from dataUrl if provided
	useEffect(() => {
		const fetchInitialData = async () => {
			// If no dataUrl, use initialData directly (no fetch needed)
			if (!block.dataUrl) {
				setLoading(false);
				return;
			}

			setLoading(true);
			setError(null);

			try {
				if (!apiBaseUrl) {
					throw new Error(translate('core:error.connect'));
				}

				const dataUrl = `${apiBaseUrl}/${block.dataUrl}`;

				const response = await authenticatedFetch(
					dataUrl,
					{
						method: 'GET',
						headers: {
							'Content-Type': 'application/json',
						},
					},
					apiBaseUrl,
				);

				if (!response.ok) {
					if (response.status === 401) {
						setError(translate('core:error.session_expired'));
						return;
					}
					const errorData = await response.json();
					const errorMsg = errorData.error || errorData.message || translate('core:error.fetch_form_data');
					setError(errorMsg);
					return;
				}

				const responseData = await response.json();
				// Use ONLY fetched data, don't merge with initialData
				// This prevents metadata from being included in form state
				setInitialData(responseData.data || responseData || {});
			} catch (err: any) {
				setError(err.message || translate('core:error.fetch_form_data_generic'));
				// On error, fall back to initialData if available
				if (block.initialData) {
					setInitialData(block.initialData);
				}
			} finally {
				setLoading(false);
			}
		};

		fetchInitialData();
	}, [block.dataUrl, block.initialData, apiBaseUrl]);

	useEffect(() => {
		// Reset success message after 3 seconds
		if (successMessage) {
			const timer = setTimeout(() => setSuccessMessage(null), 3000);
			return () => clearTimeout(timer);
		}
	}, [successMessage]);

	const handleSubmit = async (data: Record<string, any>) => {
		setError(null);
		setSuccessMessage(null);
		setResult(null);

		try {
			if (!apiBaseUrl) {
				throw new Error(translate('core:error.connect'));
			}

			const submitUrl = block.submitUrl ? `${apiBaseUrl}/${block.submitUrl}` : `${apiBaseUrl}/submit`;

			const response = await authenticatedFetch(
				submitUrl,
				{
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
					},
					body: JSON.stringify(data),
				},
				apiBaseUrl,
			);

			const responseData = await response.json();

			if (!response.ok) {
				// Extract error message from backend response
				const errorMsg =
					response.status === 401
						? translate('core:error.session_expired')
						: responseData.error || responseData.message || translate('core:error.submit_form');
				throw new ApiError(errorMsg, response.status, responseData);
			}

			// Check for redirect before showing success message
			if (handleRedirect(responseData, navigate)) {
				// Redirect was handled, exit early
				return;
			}

			// Extract success message from backend response
			const successMsg = responseData.message || translate('core:form.submitted');
			setSuccessMessage(successMsg);

			if (Array.isArray(responseData.blocks) && responseData.blocks.length > 0) {
				setResult({ blocks: responseData.blocks, widgetData: responseData.widgetData });
			}
		} catch (err: any) {
			setError(err.message || translate('core:error.generic'));
			// The form marks the field the error is about, and keeps its input as unsaved
			throw err;
		}
	};

	return (
		<>
			{error && <ErrorAlert className="mb-4" message={error} onDismiss={() => setError(null)} />}
			{successMessage && (
				<div
					role="status"
					className="mb-4 rounded-lg border border-success/30 bg-success-soft p-3 text-success-text">
					{successMessage}
				</div>
			)}
			{loading && <Spinner className="mb-4" label={translate('core:common.loading_ellipsis')} />}
			{!loading && (
				<FormRenderer
					schema={block.form}
					defaultValues={initialData}
					onSubmit={handleSubmit}
					apiBaseUrl={apiBaseUrl}
				/>
			)}
			{result && (
				<div className="mt-6" data-testid="form-block-result">
					{result.blocks.map((resultBlock, index) => (
						<BlockRenderer
							key={`${resultBlock.type}-${index}`}
							block={resultBlock}
							blockData={result.widgetData}
							apiBaseUrl={apiBaseUrl}
						/>
					))}
				</div>
			)}
		</>
	);
}
