import loaderHtml from './loader.html';
import './loader.css';

export const renderLoader = (
  container: string,
  { keepContent = false }: { keepContent?: boolean } = {}
) => {
  const loaderContainer = document.querySelector(container);
  if (!loaderContainer) {
    return;
  }
  if (keepContent) {
    loaderContainer.insertAdjacentHTML('afterbegin', loaderHtml.trim());
  } else {
    loaderContainer.innerHTML = loaderHtml;
  }
  return loaderContainer.firstElementChild;
};
