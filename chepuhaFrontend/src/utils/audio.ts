export let secretAudio: HTMLAudioElement | null = null;
export const playSecretMusic = () => {
    if (!secretAudio) {
        // preload='none': the 5MB track must not compete with first paint
        // on mobile data — it streams only when the user actually taps a boy.
        secretAudio = new Audio('music.mp3');
        secretAudio.preload = 'none';
    }
    if (secretAudio.paused) {
        secretAudio.play().catch(e => {
        });
    } else {
        secretAudio.pause();
    }
};