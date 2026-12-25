import { createRoot, type Root } from "react-dom/client";
import { MotionConfig } from "motion/react";
import { LauncherApp, type LauncherAppProps } from "./LauncherApp";
import { TranslatorApp, type TranslatorAppProps } from "./TranslatorApp";
import { GitApp, type GitAppProps } from "./git/GitApp";
import { AISettingsPanel } from "./AISettingsPanel";
import { AIModelPickerModal, type PickAIModelOptions } from "./AIModelPickerModal";

export function mountLauncherApp(host: HTMLElement, props: LauncherAppProps) {
    createRoot(host).render(
        <MotionConfig reducedMotion="user">
            <LauncherApp {...props} />
        </MotionConfig>,
    );
}

export function mountTranslatorApp(host: HTMLElement, props: TranslatorAppProps) {
    createRoot(host).render(
        <MotionConfig reducedMotion="user">
            <TranslatorApp {...props} />
        </MotionConfig>,
    );
}

export function mountGitApp(host: HTMLElement, props: GitAppProps) {
    createRoot(host).render(
        <MotionConfig reducedMotion="user">
            <GitApp {...props} />
        </MotionConfig>,
    );
}

export function mountAISettingsPanel(host: HTMLElement) {
    createRoot(host).render(
        <MotionConfig reducedMotion="user">
            <AISettingsPanel />
        </MotionConfig>,
    );
}

let aiPickerRoot: Root | null = null;
let aiPickerHost: HTMLDivElement | null = null;

/**
 * Opens the reusable lightweight AI Model Picker modal (with search, fetch models,
 * and 5-second Test Connection) and resolves to the chosen model name, or null if cancelled.
 */
export function pickAIModel(options: PickAIModelOptions = {}): Promise<string | null> {
    if (!aiPickerHost) {
        aiPickerHost = document.createElement("div");
        aiPickerHost.id = "et-ai-model-picker-host";
        document.body.appendChild(aiPickerHost);
        aiPickerRoot = createRoot(aiPickerHost);
    }

    return new Promise<string | null>((resolve) => {
        let settled = false;
        const finish = (val: string | null) => {
            if (settled) return;
            settled = true;
            renderModal(false);
            resolve(val);
        };
        const renderModal = (open: boolean) => {
            aiPickerRoot?.render(
                <MotionConfig reducedMotion="user">
                    <AIModelPickerModal
                        open={open}
                        options={options}
                        onCancel={() => finish(null)}
                        onConfirm={(model) => finish(model)}
                    />
                </MotionConfig>,
            );
        };
        renderModal(true);
    });
}
