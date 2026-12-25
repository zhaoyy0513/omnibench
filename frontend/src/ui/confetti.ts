// ============================================================================
// Lightweight Zero-Dependency Canvas Confetti Burst (🎉)
// Auto-removes canvas on completion; respects prefers-reduced-motion.
// ============================================================================

interface Particle {
    x: number;
    y: number;
    vx: number;
    vy: number;
    size: number;
    color: string;
    rot: number;
    vRot: number;
    alpha: number;
    shape: "rect" | "circle";
}

const COLORS = ["#3b82f6", "#8b5cf6", "#10b981", "#f59e0b", "#ec4899", "#06b6d4", "#f97316"];

export function launchConfetti(originX?: number, originY?: number) {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    const canvas = document.createElement("canvas");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth;
    const h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.cssText =
        "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:9999;";
    document.body.appendChild(canvas);

    const ctx = canvas.getContext("2d");
    if (!ctx) {
        canvas.remove();
        return;
    }
    ctx.scale(dpr, dpr);

    const ox = originX ?? w * 0.5;
    const oy = originY ?? h * 0.45;
    const isCorner = ox > w * 0.72 && oy > h * 0.72;

    const particles: Particle[] = [];
    const count = 58;
    for (let i = 0; i < count; i++) {
        // Shoot upward-left if originating from bottom-right pill, else radial fountain
        const angle = isCorner
            ? -Math.PI * 0.55 - (Math.random() - 0.5) * 1.15
            : -Math.PI / 2 + (Math.random() - 0.5) * 2.4;
        const speed = (isCorner ? 6.5 : 5.5) + Math.random() * 8.5;
        particles.push({
            x: ox + (Math.random() - 0.5) * 16,
            y: oy + (Math.random() - 0.5) * 10,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed - 1.5,
            size: 5 + Math.random() * 5,
            color: COLORS[i % COLORS.length],
            rot: Math.random() * Math.PI * 2,
            vRot: (Math.random() - 0.5) * 0.28,
            alpha: 1,
            shape: i % 3 === 0 ? "circle" : "rect",
        });
    }

    const start = performance.now();
    const duration = 1650;

    const tick = (now: number) => {
        const elapsed = now - start;
        if (elapsed >= duration) {
            canvas.remove();
            return;
        }
        ctx.clearRect(0, 0, w, h);
        const fadeStart = duration * 0.58;

        for (const p of particles) {
            p.vx *= 0.982;
            p.vy = p.vy * 0.985 + 0.24; // gentle gravity
            p.x += p.vx;
            p.y += p.vy;
            p.rot += p.vRot;
            if (elapsed > fadeStart) {
                p.alpha = Math.max(0, 1 - (elapsed - fadeStart) / (duration - fadeStart));
            }
            ctx.save();
            ctx.globalAlpha = p.alpha;
            ctx.translate(p.x, p.y);
            ctx.rotate(p.rot);
            ctx.fillStyle = p.color;
            if (p.shape === "circle") {
                ctx.beginPath();
                ctx.arc(0, 0, p.size * 0.45, 0, Math.PI * 2);
                ctx.fill();
            } else {
                ctx.fillRect(-p.size * 0.5, -p.size * 0.3, p.size, p.size * 0.6);
            }
            ctx.restore();
        }
        requestAnimationFrame(tick);
    };

    requestAnimationFrame(tick);
}

/**
 * Brief crimson edge pulse + gentle workbench shake on build/deploy failure (🚨).
 * Respects prefers-reduced-motion.
 */
export function launchErrorPulse() {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    const overlay = document.createElement("div");
    overlay.className = "wb-error-pulse-overlay";
    document.body.appendChild(overlay);
    window.setTimeout(() => overlay.remove(), 700);

    const wb = document.getElementById("workbench");
    if (wb && !wb.classList.contains("hidden")) {
        wb.classList.remove("wb-shake");
        // Force reflow so rapid consecutive failures re-trigger the animation
        void wb.offsetWidth;
        wb.classList.add("wb-shake");
        window.setTimeout(() => wb.classList.remove("wb-shake"), 420);
    }
}
