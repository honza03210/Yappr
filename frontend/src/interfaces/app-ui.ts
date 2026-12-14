/**
 * An interface to keep HTML elements inside UI manager with no need to look them up in DOM
 */
export interface AppUI {
    nameInput: HTMLInputElement;
    passwordInput: HTMLInputElement;
    roomIDInput: HTMLInputElement;
    roomHint: HTMLElement;
    errorMsgLabel: HTMLElement;
    joinForm: HTMLFormElement;
    joinButton: HTMLButtonElement;
    muteButton: HTMLButtonElement;
    peerContainer: HTMLUListElement;
    audioCtx: AudioContext | undefined;
    localAudioStream: MediaStream | undefined;
}
