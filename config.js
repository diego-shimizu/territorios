/*
 * Configuração do app do publicador. É o ÚNICO arquivo que precisa ser editado.
 *
 * API: o "URL do app da Web" do Apps Script (Implantar → Gerenciar implantações),
 *      o mesmo endereço da gestão, SEM o "?gestao" no final. Termina em /exec.
 * CENTRO: onde o mapa abre quando o território ainda não tem endereços (latitude, longitude).
 */
var CONFIG = {
  API: 'https://script.google.com/macros/s/AKfycbwO_KcE25ZwjcBsu_VdmF2rA3nLHbPDgKsMavsHfGkBewQT0YcXMBXnInG4ZqyxUqDMRw/exec',
  CENTRO: [-21.68, -51.07]
};
