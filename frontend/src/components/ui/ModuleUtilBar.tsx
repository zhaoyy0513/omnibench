import { Dice5, Eye, LayoutGrid, Settings } from "lucide-react";
import {
    focusLauncherHub,
    togglePeekWallpaper,
    toggleQuickLanguage,
} from "../../views/settings-modal";

export interface ModuleUtilBarProps {
    onOpenWallpaper: () => void;
    onOpenSettings: () => void;
    settingsLabel?: string;
    settingsTitle?: string;
    settingsTourId?: string;
}

/**
 * Unified 5-item Top-Right Module Utility Bar (per AGENTS.md Section 2):
 * 1. Return to Launcher Hub  2. Quick ZH/EN toggle  3. Random Wallpaper
 * 4. Peek Wallpaper (auto-shown when wallpaper is set)  5. Settings / AI Settings
 */
export function ModuleUtilBar({
    onOpenWallpaper,
    onOpenSettings,
    settingsLabel = "偏好设置",
    settingsTitle = "偏好设置（AI / 主题 / 壁纸 / 新手引导）",
    settingsTourId,
}: ModuleUtilBarProps) {
    return (
        <div className="omni-util-group" role="toolbar" aria-label="通用工具栏">
            <button
                type="button"
                className="omni-util-btn"
                onClick={focusLauncherHub}
                title="回到 OmniBench 主工具台"
                aria-label="回到工作台"
            >
                <LayoutGrid className="w-3.5 h-3.5" />
            </button>
            <button
                type="button"
                className="omni-util-btn omni-util-lang"
                onClick={() => void toggleQuickLanguage()}
                title="快速切换中 / 英文"
            >
                中/EN
            </button>
            <button
                type="button"
                className="omni-util-btn"
                onClick={onOpenWallpaper}
                title="随机换壁纸"
                aria-label="随机换壁纸"
            >
                <Dice5 className="w-3.5 h-3.5" />
            </button>
            <button
                type="button"
                className="omni-util-btn peek-wallpaper-btn"
                onClick={togglePeekWallpaper}
                title="隐藏面板欣赏壁纸（ESC 恢复）"
                aria-label="赏图"
            >
                <Eye className="w-3.5 h-3.5" />
            </button>
            <button
                type="button"
                className="omni-util-btn omni-util-settings"
                data-tour={settingsTourId}
                onClick={onOpenSettings}
                title={settingsTitle}
            >
                <Settings className="w-3.5 h-3.5" />
                <span>{settingsLabel}</span>
            </button>
        </div>
    );
}
