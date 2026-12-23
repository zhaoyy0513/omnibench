// ============================================================================
// Persistent File-Backed Store for Markdown Virtual Translations
// Stored directly inside <AppDataDir>/md_translations.json so it moves
// seamlessly with the user's configured App Data Directory (zero external DB
// bloat, never modifies .md files on disk).
// ============================================================================

import { SettingsService } from "../../bindings/omnibench/services";
import {
    MarkdownDocTransState,
    MarkdownPinnedTrans,
} from "../../bindings/omnibench/services/models";

export interface PinnedVirtualTrans {
    text: string;
    engineLabel: string;
    isAI: boolean;
}

export interface DocTransState {
    docKey: string;
    active: boolean;
    useAI: boolean;
    pinned: Record<string, PinnedVirtualTrans>;
    updatedAt: number;
}

let loadedStore: {
    kv: Record<string, string>;
    docs: Record<string, DocTransState>;
} | null = null;
let loadPromise: Promise<void> | null = null;

async function ensureLoaded(): Promise<void> {
    if (loadedStore) return;
    if (!loadPromise) {
        loadPromise = SettingsService.GetMarkdownTranslationStore()
            .then((res) => {
                const docs: Record<string, DocTransState> = {};
                if (res.docs) {
                    for (const [k, v] of Object.entries(res.docs)) {
                        if (!v) continue;
                        const pinned: Record<string, PinnedVirtualTrans> = {};
                        if (v.pinned) {
                            for (const [pk, pv] of Object.entries(v.pinned)) {
                                if (pv) {
                                    pinned[pk] = {
                                        text: pv.text,
                                        engineLabel: pv.engineLabel,
                                        isAI: Boolean(pv.isAI),
                                    };
                                }
                            }
                        }
                        docs[k] = {
                            docKey: v.docKey || k,
                            active: Boolean(v.active),
                            useAI: Boolean(v.useAI),
                            pinned,
                            updatedAt: v.updatedAt || 0,
                        };
                    }
                }
                const kv: Record<string, string> = {};
                if (res.kv) {
                    for (const [k, v] of Object.entries(res.kv)) {
                        if (typeof v === "string") kv[k] = v;
                    }
                }
                loadedStore = { kv, docs };
            })
            .catch(() => {
                loadedStore = { kv: {}, docs: {} };
            });
    }
    await loadPromise;
}

export async function getCachedParagraph(key: string): Promise<string | undefined> {
    await ensureLoaded();
    return loadedStore?.kv[key];
}

export async function putCachedParagraph(key: string, value: string): Promise<void> {
    await ensureLoaded();
    if (loadedStore) loadedStore.kv[key] = value;
    await SettingsService.PutMarkdownParagraphTranslation(key, value).catch(() => {});
}

export async function getDocTransState(docKey: string): Promise<DocTransState | null> {
    if (!docKey) return null;
    await ensureLoaded();
    return loadedStore?.docs[docKey] || null;
}

export async function saveDocTransState(state: DocTransState): Promise<void> {
    if (!state.docKey) return;
    await ensureLoaded();
    if (loadedStore) loadedStore.docs[state.docKey] = state;

    const pinnedModel: Record<string, MarkdownPinnedTrans> = {};
    for (const [k, v] of Object.entries(state.pinned || {})) {
        pinnedModel[k] = new MarkdownPinnedTrans({
            text: v.text,
            engineLabel: v.engineLabel,
            isAI: v.isAI,
        });
    }
    await SettingsService.SaveMarkdownDocTransState(
        new MarkdownDocTransState({
            docKey: state.docKey,
            active: state.active,
            useAI: state.useAI,
            pinned: pinnedModel,
            updatedAt: state.updatedAt || Date.now(),
        }),
    ).catch(() => {});
}
