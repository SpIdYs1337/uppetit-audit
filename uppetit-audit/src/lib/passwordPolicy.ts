import { MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH } from './sessionPolicy';

export const PASSWORD_REQUIREMENTS = `Пароль должен содержать от ${MIN_PASSWORD_LENGTH} до ${MAX_PASSWORD_LENGTH} символов, минимум одну заглавную букву и один спецсимвол (например, !, @ или #).`;

// Shared by the browser and API; spaces do not count as special characters.
export function passwordIsAllowed(password: string) {
  return password.length >= MIN_PASSWORD_LENGTH && password.length <= MAX_PASSWORD_LENGTH
    && /\p{Lu}/u.test(password) && /[\p{P}\p{S}]/u.test(password);
}
