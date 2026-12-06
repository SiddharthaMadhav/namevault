// MyProtocol app bundle v3
const ROUTER = "0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D";
const ORDER_BOOK = "0x1F98431c8aD98523631AE4a59f267346ea31F984";
document.getElementById("connect").onclick = () => {
  document.getElementById("out").textContent = "Swaps go through " + ROUTER + ", limit orders through " + ORDER_BOOK + " (demo)";
};
