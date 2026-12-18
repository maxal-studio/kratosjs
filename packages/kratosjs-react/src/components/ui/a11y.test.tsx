import React from 'react';
import { describe, expect, it } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { ToastProvider, useToast } from './Toast';
import { Label } from './Label';
import { ErrorAlert } from './ErrorAlert';
import { Input } from './Input';

describe('announced and named for assistive tech', () => {
	it('keeps the toast live region in the page before any toast, and adds the text to it', () => {
		let api: ReturnType<typeof useToast> | undefined;
		function Probe() {
			api = useToast();
			return null;
		}
		render(
			<ToastProvider>
				<Probe />
			</ToastProvider>,
		);
		const region = screen.getByRole('status');
		expect(region).toHaveAttribute('aria-live', 'polite');
		expect(region).toBeEmptyDOMElement();
		act(() => api!.success('Saved'));
		expect(screen.getByRole('status')).toBe(region);
		expect(region).toHaveTextContent('Saved');
	});

	it('does not read the required star aloud', () => {
		render(
			<Label htmlFor="x" required>
				Email
			</Label>,
		);
		expect(screen.getByText('*')).toHaveAttribute('aria-hidden', 'true');
	});

	it('marks an invalid input for assistive tech', () => {
		render(<Input aria-label="Code" invalid />);
		expect(screen.getByLabelText('Code')).toHaveAttribute('aria-invalid', 'true');
	});

	it('lets a field point at the error with aria-describedby', () => {
		render(<ErrorAlert id="code-error" message="Wrong code" />);
		expect(screen.getByRole('alert')).toHaveAttribute('id', 'code-error');
	});
});
