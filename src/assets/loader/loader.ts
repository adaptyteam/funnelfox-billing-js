import loaderHtml from './loader.html';
import './loader.css';

export const loaderConfig = {
  html: loaderHtml,
  selectors: {
    loaderContainer: '.ff-sdk-loader-container',
    loader: '.ff-sdk-loader',
  },
};

export const renderLoader = (
  container: string,
  { keepContent = false }: { keepContent?: boolean } = {}
) => {
  const loaderContainer = document.querySelector(container);
  if (!loaderContainer) {
    return;
  }
  if (keepContent) {
    loaderContainer.insertAdjacentHTML('afterbegin', loaderConfig.html.trim());
  } else {
    loaderContainer.innerHTML = loaderConfig.html;
  }
  const node = loaderContainer.firstElementChild;
  return node?.matches(loaderConfig.selectors.loaderContainer)
    ? node
    : undefined;
};
