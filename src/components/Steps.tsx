import type { Step } from '../lib/types';
import './Steps.css';

interface StepsProps {
  currentStep: Step;
}

const stepLabels: Record<Step, string> = {
  vk_auth: 'Connect VK',
  spotify_auth: 'Connect Spotify',
  extracting: 'Extract Tracks',
  matching: 'Match Tracks',
  review: 'Review',
  confirm: 'Confirm',
  transfer: 'Transfer',
  done: 'Done',
};

const stepOrder: Step[] = [
  'vk_auth',
  'spotify_auth',
  'matching',
  'review',
  'transfer',
  'done',
];

export function Steps({ currentStep }: StepsProps) {
  const currentIndex = stepOrder.indexOf(currentStep);

  return (
    <div className="steps">
      {stepOrder.map((step, index) => {
        const isActive = step === currentStep;
        const isCompleted = index < currentIndex;
        const isDisabled = index > currentIndex;

        return (
          <div
            key={step}
            className={`step ${isActive ? 'step--active' : ''} ${
              isCompleted ? 'step--completed' : ''
            } ${isDisabled ? 'step--disabled' : ''}`}
          >
            <div className="step-indicator">
              {isCompleted ? (
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <path
                    d="M13.5 4L6 11.5L2.5 8"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              ) : (
                index + 1
              )}
            </div>
            <span className="step-label">{stepLabels[step]}</span>
          </div>
        );
      })}
    </div>
  );
}
