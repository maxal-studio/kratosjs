import { createContext, useContext, useEffect } from 'react';
import { useStableCallback } from '../../hooks/useStableCallback';

/** The filters whose choice is made but not applied yet: the panel around them applies it when it closes. */
export const FilterDraftsContext = createContext<Set<() => void> | null>(null);

/** While `active`, the filters panel calls `apply` when it closes. */
export function useFilterDraft(active: boolean, apply: () => void): void {
	const drafts = useContext(FilterDraftsContext);
	const applyDraft = useStableCallback(apply);
	useEffect(() => {
		if (!active || !drafts) return;
		drafts.add(applyDraft);
		return () => {
			drafts.delete(applyDraft);
		};
	}, [active, drafts, applyDraft]);
}
