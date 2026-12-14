/**
 * The page's controls, looked up once with no need to look them up in DOM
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
}
